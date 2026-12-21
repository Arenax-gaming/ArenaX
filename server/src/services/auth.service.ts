import bcrypt from 'bcrypt';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import axios from 'axios';
import { authConfig } from '../config/auth.config';
import {
    DatabaseTransactionClient,
    getDatabaseClient
} from './database.service';
import { HttpError } from '../utils/http-error';
import stellarWalletService from './stellar-wallet.service';
import emailService from './email.service';
import { logger } from './logger.service';
import {
    resolveTwitchProfileFromAuthorizationCode,
    validateTwitchToken
} from './twitch-oauth.service';
import { notificationService } from './notification.service';

const BCRYPT_ROUNDS = 12;
const MAX_USERNAME_LENGTH = 24;
const MIN_USERNAME_LENGTH = 3;
const MAX_USERNAME_ATTEMPTS = 25;

const toTokenHash = (token: string): string =>
    crypto.createHash('sha256').update(token).digest('hex');

const constantTimeEquals = (left: string, right: string): boolean => {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);

    if (leftBuffer.length !== rightBuffer.length) {
        return false;
    }

    return crypto.timingSafeEqual(leftBuffer, rightBuffer);
};

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const sanitizeUsername = (username: string): string =>
    username
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '')
        .slice(0, MAX_USERNAME_LENGTH);

const buildUsernameBase = (email: string, username?: string): string => {
    if (username) {
        const sanitized = sanitizeUsername(username);
        if (sanitized.length < MIN_USERNAME_LENGTH) {
            throw new HttpError(
                400,
                `username must contain at least ${MIN_USERNAME_LENGTH} characters`
            );
        }
        return sanitized;
    }

    const localPart = email.split('@')[0] || 'player';
    const sanitizedLocalPart = sanitizeUsername(localPart);
    if (sanitizedLocalPart.length >= MIN_USERNAME_LENGTH) {
        return sanitizedLocalPart;
    }

    return `player${Math.floor(Math.random() * 9000 + 1000)}`;
};

const buildCandidateUsername = (base: string, attempt: number): string => {
    if (attempt === 0) {
        return base;
    }

    const suffix = `${Math.floor(Math.random() * 9000 + 1000)}`;
    const maxBaseLength = MAX_USERNAME_LENGTH - suffix.length;
    return `${base.slice(0, maxBaseLength)}${suffix}`;
};

const isUniqueConstraintError = (error: unknown, field?: string): boolean => {
    if (!error || typeof error !== 'object') {
        return false;
    }

    const typedError = error as { code?: string; meta?: { target?: unknown } };
    if (typedError.code !== 'P2002') {
        return false;
    }

    if (!field) {
        return true;
    }

    const target = typedError.meta?.target;
    if (!Array.isArray(target)) {
        return false;
    }

    return target.includes(field);
};

const mapUserToSafeUser = (user: {
    id: string;
    email: string;
    username: string;
    role: string;
    bio: string | null;
    socials: unknown;
    createdAt: Date;
    updatedAt: Date;
    isVerified: boolean;
}) => ({
    id: user.id,
    email: user.email,
    username: user.username,
    role: user.role,
    bio: user.bio,
    socials: user.socials,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    isVerified: user.isVerified
});

const createAccessToken = (user: {
    id: string;
    email: string;
    username: string;
    role: string;
    isVerified?: boolean;
}): string =>
    jwt.sign(
        {
            email: user.email,
            username: user.username,
            role: user.role,
            isVerified: user.isVerified ?? false
        },
        authConfig.signingKey,
        {
            algorithm: authConfig.jwtAlgorithm,
            expiresIn:
                authConfig.accessTokenTtl as jwt.SignOptions['expiresIn'],
            subject: user.id
        }
    );

export const IMPERSONATION_TOKEN_TTL_SECONDS = 15 * 60;

/**
 * Issues a short-lived (15 min) access token that lets a SUPER_ADMIN act as
 * `targetUserId`. The token carries an `impersonated_by` claim for audit and
 * is never paired with a refresh token. Admin accounts cannot be impersonated.
 */
export const createImpersonationToken = async (
    adminId: string,
    targetUserId: string
): Promise<{ accessToken: string; expiresAt: string; user: { id: string; username: string; role: string } }> => {
    const prisma = getDatabaseClient();
    const target = await prisma.user.findUnique({
        where: { id: targetUserId },
        select: { id: true, email: true, username: true, role: true, isVerified: true }
    });

    if (!target) {
        throw new HttpError(404, 'User not found');
    }
    if (target.id === adminId) {
        throw new HttpError(400, 'Cannot impersonate yourself');
    }
    if (['ADMIN', 'SUPER_ADMIN'].includes(String(target.role).toUpperCase())) {
        throw new HttpError(403, 'Impersonating admin accounts is not allowed');
    }

    const accessToken = jwt.sign(
        {
            email: target.email,
            username: target.username,
            role: target.role,
            isVerified: target.isVerified ?? false,
            impersonated_by: adminId,
            type: 'impersonation'
        },
        authConfig.signingKey,
        {
            algorithm: authConfig.jwtAlgorithm,
            expiresIn: IMPERSONATION_TOKEN_TTL_SECONDS,
            subject: target.id,
            jwtid: crypto.randomUUID()
        }
    );

    return {
        accessToken,
        expiresAt: new Date(Date.now() + IMPERSONATION_TOKEN_TTL_SECONDS * 1000).toISOString(),
        user: { id: target.id, username: target.username, role: target.role }
    };
};

export const createVerificationToken = (userId: string, email: string): string =>
    jwt.sign(
        {
            email,
            type: 'email_verification'
        },
        authConfig.signingKey,
        {
            algorithm: authConfig.jwtAlgorithm,
            expiresIn: '24h',
            subject: userId,
            jwtid: crypto.randomUUID()
        }
    );

const generateRefreshToken = (): string => crypto.randomBytes(64).toString('hex');

const revokeTokenFamily = async (familyId: string): Promise<void> => {
    const prisma = getDatabaseClient();
    await prisma.refreshToken.updateMany({
        where: {
            familyId,
            revokedAt: null
        },
        data: {
            revokedAt: new Date()
        }
    });
};

const createRefreshTokenRecord = async (
    tx: DatabaseTransactionClient,
    params: {
        userId: string;
        familyId: string;
        parentTokenId?: string | null;
    }
): Promise<{ token: string; recordId: string }> => {
    const rawToken = generateRefreshToken();
    const tokenHash = toTokenHash(rawToken);
    const refreshTokenRecord = await tx.refreshToken.create({
        data: {
            userId: params.userId,
            familyId: params.familyId,
            parentTokenId: params.parentTokenId ?? null,
            tokenHash,
            expiresAt: new Date(Date.now() + authConfig.refreshTokenTtlMs)
        }
    });

    return { token: rawToken, recordId: refreshTokenRecord.id };
};

export interface RegisterInput {
    email: string;
    password: string;
    username?: string;
}

export interface LoginInput {
    email: string;
    password: string;
}

export interface RefreshInput {
    refreshToken: string;
}

export interface LogoutInput {
    refreshToken: string;
}

interface UserForSession {
    id: string;
    email: string;
    username: string;
    role: string;
    bio: string | null;
    socials: unknown;
    createdAt: Date;
    updatedAt: Date;
    isVerified?: boolean;
}

const issueSessionTokens = async (
    user: UserForSession,
    params?: {
        familyId?: string;
        parentTokenId?: string | null;
    }
): Promise<{
    accessToken: string;
    refreshToken: string;
}> => {
    const prisma = getDatabaseClient();
    const accessToken = createAccessToken(user);

    const refreshToken = await prisma.$transaction(async (tx) => {
        const { token, recordId } = await createRefreshTokenRecord(tx, {
            userId: user.id,
            familyId: params?.familyId || crypto.randomUUID(),
            parentTokenId: params?.parentTokenId
        });

        if (params?.parentTokenId) {
            await tx.refreshToken.update({
                where: { id: params.parentTokenId },
                data: {
                    revokedAt: new Date(),
                    replacedByTokenId: recordId
                }
            });
        }

        return token;
    });

    return { accessToken, refreshToken };
};

export const registerUser = async (input: RegisterInput) => {
    const prisma = getDatabaseClient();
    const normalizedEmail = normalizeEmail(input.email);

    const existingByEmail = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true }
    });

    if (existingByEmail) {
        throw new HttpError(409, 'Email already in use');
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const usernameBase = buildUsernameBase(normalizedEmail, input.username);

    for (let attempt = 0; attempt < MAX_USERNAME_ATTEMPTS; attempt += 1) {
        const candidate = buildCandidateUsername(usernameBase, attempt);
        try {
            const createdUser = await prisma.$transaction(async (tx) => {
                const user = await tx.user.create({
                    data: {
                        email: normalizedEmail,
                        username: candidate,
                        passwordHash,
                        provider: 'EMAIL',
                        isVerified: false
                    }
                });

                await stellarWalletService.registerUserWallet(user.id, tx);
                return user;
            });

            // Generate and send signed verification email (24-hour expiration)
            const verificationToken = createVerificationToken(createdUser.id, normalizedEmail);
            const verificationTokenHash = toTokenHash(verificationToken);
            const verificationTokenExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

            await prisma.user.update({
                where: { id: createdUser.id },
                data: {
                    verificationToken: verificationTokenHash,
                    verificationTokenExpires
                }
            });

            try {
                await emailService.sendVerificationEmail(normalizedEmail, verificationToken);
            } catch (emailError) {
                logger.warn('Failed to send verification email', {
                    userId: createdUser.id,
                    email: normalizedEmail,
                    error: emailError
                });
                // Don't fail registration if email fails
            }

            try {
                await notificationService.createDefaultPreferences(createdUser.id);
            } catch (prefError) {
                logger.warn('Failed to initialize default notification preferences', {
                    userId: createdUser.id,
                    error: prefError,
                });
            }

            const tokens = await issueSessionTokens(createdUser);

            logger.info('User registered', {
                userId: createdUser.id,
                username: createdUser.username,
                provider: 'EMAIL'
            });

            return {
                user: mapUserToSafeUser(createdUser),
                tokens: {
                    accessToken: tokens.accessToken,
                    refreshToken: tokens.refreshToken,
                    accessTokenTtl: authConfig.accessTokenTtl,
                    refreshTokenTtl: authConfig.refreshTokenTtl
                }
            };
        } catch (error) {
            if (isUniqueConstraintError(error, 'email')) {
                throw new HttpError(409, 'Email already in use');
            }

            if (isUniqueConstraintError(error, 'username')) {
                continue;
            }

            throw error;
        }
    }

    throw new HttpError(500, 'Unable to generate a unique username');
};

export const loginUser = async (input: LoginInput) => {
    const prisma = getDatabaseClient();
    const normalizedEmail = normalizeEmail(input.email);
    const user = await prisma.user.findUnique({
        where: { email: normalizedEmail }
    });

    if (!user) {
        throw new HttpError(401, 'Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(input.password, user.passwordHash);
    if (!isPasswordValid) {
        logger.warn('Failed login attempt', { email: normalizedEmail });
        throw new HttpError(401, 'Invalid credentials');
    }

    const twoFactor = getTwoFactorData(user.id);
    if (twoFactor && twoFactor.enabled) {
        const tempToken = createTemp2FAToken(user.id);
        logger.info('User login requires 2FA second step', { userId: user.id });
        return {
            requires2FA: true,
            tempToken,
            message: 'Two-factor authentication code required'
        };
    }

    const tokens = await issueSessionTokens(user);

    logger.info('User logged in', { userId: user.id, username: user.username });

    return {
        user: mapUserToSafeUser(user),
        tokens: {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            accessTokenTtl: authConfig.accessTokenTtl,
            refreshTokenTtl: authConfig.refreshTokenTtl
        }
    };
};

export const refreshSession = async (input: RefreshInput) => {
    const prisma = getDatabaseClient();
    const incomingTokenHash = toTokenHash(input.refreshToken);
    const storedToken = await prisma.refreshToken.findUnique({
        where: { tokenHash: incomingTokenHash },
        include: {
            user: true
        }
    });

    if (!storedToken) {
        throw new HttpError(401, 'Invalid refresh token');
    }

    if (!constantTimeEquals(storedToken.tokenHash, incomingTokenHash)) {
        throw new HttpError(401, 'Invalid refresh token');
    }

    if (storedToken.revokedAt) {
        // #1385 — If this token was already rotated (replacedByTokenId is set),
        // a previously-valid token is being replayed: reuse attack detected.
        // Revoke the entire family immediately and emit a security event so the
        // incident is surfaced in monitoring / SIEM.
        if (storedToken.replacedByTokenId) {
            await revokeTokenFamily(storedToken.familyId);
            logger.error('SECURITY: Refresh token reuse detected — entire token family invalidated', {
                event: 'token_reuse_detected',
                userId: storedToken.userId,
                familyId: storedToken.familyId,
                revokedTokenId: storedToken.id,
            });
            throw new HttpError(
                401,
                'Refresh token reuse detected, please login again'
            );
        }
        // Token was explicitly revoked (logout) but not replaced — not a reuse.
        throw new HttpError(401, 'Invalid refresh token');
    }

    if (storedToken.expiresAt.getTime() <= Date.now()) {
        await prisma.refreshToken.update({
            where: { id: storedToken.id },
            data: { revokedAt: new Date() }
        });
        throw new HttpError(401, 'Refresh token expired');
    }

    const tokens = await issueSessionTokens(storedToken.user, {
        familyId: storedToken.familyId,
        parentTokenId: storedToken.id
    });

    return {
        user: mapUserToSafeUser(storedToken.user),
        tokens: {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            accessTokenTtl: authConfig.accessTokenTtl,
            refreshTokenTtl: authConfig.refreshTokenTtl
        }
    };
};

export const logoutUser = async (input: LogoutInput): Promise<void> => {
    const prisma = getDatabaseClient();
    const incomingTokenHash = toTokenHash(input.refreshToken);
    const storedToken = await prisma.refreshToken.findUnique({
        where: { tokenHash: incomingTokenHash }
    });

    if (!storedToken) {
        return;
    }

    if (!constantTimeEquals(storedToken.tokenHash, incomingTokenHash)) {
        return;
    }

    if (!storedToken.revokedAt) {
        await prisma.refreshToken.update({
            where: { id: storedToken.id },
            data: { revokedAt: new Date() }
        });
        logger.info('User logged out', { userId: storedToken.userId });
    }
};

export interface SocialAuthInput {
    provider: 'google' | 'discord' | 'twitch';
    /** Pre-obtained provider access token (google/discord, plus legacy twitch). */
    accessToken?: string;
    /** Twitch Authorization Code flow — preferred over `accessToken` (#1160). */
    code?: string;
    /** Required with `code`; must match the redirect URI used to obtain it. */
    redirectUri?: string;
}

const requireAccessToken = (accessToken: string | undefined, provider: string): string => {
    if (!accessToken) {
        throw new HttpError(400, `${provider} login requires an accessToken`);
    }
    return accessToken;
};

/**
 * Resolve the Twitch profile for a login attempt (#1160).
 *
 * Prefers the Authorization Code flow: the client sends a short-lived code
 * that we redeem server-side with our client secret, so a token obtained by
 * another Twitch application can never be substituted for ours. The legacy
 * access-token path is kept for existing clients but is now introspected and
 * rejected unless Twitch confirms the token was issued to our client_id.
 */
const resolveTwitchProfile = async (
    input: SocialAuthInput
): Promise<{ email: string; username: string; providerId: string }> => {
    if (input.code) {
        if (!input.redirectUri) {
            throw new HttpError(400, 'redirectUri is required to complete Twitch login');
        }
        return resolveTwitchProfileFromAuthorizationCode(input.code, input.redirectUri);
    }

    if (input.accessToken) {
        return validateTwitchToken(input.accessToken);
    }

    throw new HttpError(
        400,
        'Twitch login requires either an authorization code or an access token'
    );
};

export const authenticateSocial = async (input: SocialAuthInput) => {
    const prisma = getDatabaseClient();

    let userProfile: { email: string; username: string; providerId: string };
    switch (input.provider) {
        case 'google':
            userProfile = await validateGoogleToken(requireAccessToken(input.accessToken, 'Google'));
            break;
        case 'discord':
            userProfile = await validateDiscordToken(
                requireAccessToken(input.accessToken, 'Discord')
            );
            break;
        case 'twitch':
            userProfile = await resolveTwitchProfile(input);
            break;
        default:
            throw new HttpError(400, 'Unsupported provider');
    }

    const normalizedEmail = normalizeEmail(userProfile.email);

    // Try to find user by provider id first
    let user = await prisma.user.findFirst({
        where: {
            provider: input.provider.toUpperCase(),
            providerId: userProfile.providerId
        }
    });

    if (!user) {
        // Try to find by email to link accounts
        user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

        if (user) {
            user = await prisma.user.update({
                where: { id: user.id },
                data: {
                    provider: input.provider.toUpperCase(),
                    providerId: userProfile.providerId,
                    isVerified: true
                }
            });
        } else {
            const usernameBase = buildUsernameBase(normalizedEmail, userProfile.username);

            for (let attempt = 0; attempt < MAX_USERNAME_ATTEMPTS; attempt += 1) {
                const candidate = buildCandidateUsername(usernameBase, attempt);
                try {
                    user = await prisma.$transaction(async (tx) => {
                        const newUser = await tx.user.create({
                            data: {
                                email: normalizedEmail,
                                username: candidate,
                                passwordHash: '',
                                isVerified: true,
                                provider: input.provider.toUpperCase(),
                                providerId: userProfile.providerId
                            }
                        });

                        await stellarWalletService.registerUserWallet(newUser.id, tx);
                        return newUser;
                    });
                    try {
                        await notificationService.createDefaultPreferences(user.id);
                    } catch {}
                    break;
                } catch (error) {
                    if (isUniqueConstraintError(error, 'email')) {
                        throw new HttpError(409, 'Email already in use');
                    }
                    if (isUniqueConstraintError(error, 'username')) {
                        continue;
                    }
                    throw error;
                }
            }
        }
    }

    if (!user) {
        throw new HttpError(500, 'Unable to create user from social login');
    }

    const tokens = await issueSessionTokens(user);

    return {
        user: mapUserToSafeUser(user),
        tokens: {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            accessTokenTtl: authConfig.accessTokenTtl,
            refreshTokenTtl: authConfig.refreshTokenTtl
        }
    };
};

// OAuth validation functions
async function validateGoogleToken(accessToken: string): Promise<{ email: string; username: string; providerId: string }> {
    const response = await axios.get('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    
    const { email, sub, name } = response.data;
    return {
        email,
        username: name || email.split('@')[0],
        providerId: sub
    };
}

async function validateDiscordToken(accessToken: string): Promise<{ email: string; username: string; providerId: string }> {
    const response = await axios.get('https://discord.com/api/users/@me', {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    
    const { email, id, username: discordUsername, global_name } = response.data;
    return {
        email: email || `${id}@discord.local`,
        username: global_name || discordUsername || `discord_${id}`,
        providerId: id
    };
}

export const createGuestSession = async () => {
    const prisma = getDatabaseClient();
    
    const guestId = crypto.randomUUID();
    const guestEmail = `guest_${guestId}@arenax.gg`;
    const guestUsername = `guest_${guestId.slice(0, 8)}`;
    
    const user = await prisma.$transaction(async (tx) => {
        const guestUser = await tx.user.create({
            data: {
                email: guestEmail,
                username: guestUsername,
                passwordHash: '', // No password for guests
                isVerified: false,
                role: 'GUEST'
            }
        });
        
        await stellarWalletService.registerUserWallet(guestUser.id, tx);
        return guestUser;
    });
    
    const tokens = await issueSessionTokens(user);
    
    return {
        user: mapUserToSafeUser(user),
        tokens: {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            accessTokenTtl: authConfig.accessTokenTtl,
            refreshTokenTtl: authConfig.refreshTokenTtl
        },
        isGuest: true
    };
};

export interface VerifyEmailInput {
    token: string;
}

export const verifyEmail = async (input: VerifyEmailInput) => {
    const prisma = getDatabaseClient();

    // Verify signed JWT if token is formatted as a JWT
    let jwtPayload: { sub?: string; email?: string; type?: string } | null = null;
    try {
        const decoded = jwt.verify(input.token, authConfig.verificationKey, {
            algorithms: [authConfig.jwtAlgorithm]
        }) as { sub?: string; email?: string; type?: string };
        if (decoded && decoded.type === 'email_verification') {
            jwtPayload = decoded;
        }
    } catch (err) {
        if (err instanceof jwt.TokenExpiredError) {
            throw new HttpError(400, 'Verification token has expired');
        }
    }

    const tokenHash = toTokenHash(input.token);

    const user = await prisma.user.findFirst({
        where: {
            OR: [
                { verificationToken: tokenHash },
                { verificationToken: input.token },
                ...(jwtPayload?.sub ? [{ id: jwtPayload.sub }] : [])
            ]
        }
    });

    if (!user) {
        throw new HttpError(400, 'Invalid verification token');
    }

    if (user.isVerified) {
        throw new HttpError(400, 'Email already verified');
    }

    if (
        user.verificationToken &&
        user.verificationToken !== tokenHash &&
        user.verificationToken !== input.token
    ) {
        throw new HttpError(400, 'Invalid verification token');
    }

    if (!user.verificationTokenExpires || user.verificationTokenExpires.getTime() <= Date.now()) {
        throw new HttpError(400, 'Verification token has expired');
    }

    await prisma.user.update({
        where: { id: user.id },
        data: {
            isVerified: true,
            verificationToken: null,
            verificationTokenExpires: null
        }
    });

    try {
        await emailService.sendWelcomeEmail(user.email, user.username);
    } catch (emailError) {
        logger.warn('Failed to send welcome email', {
            userId: user.id,
            email: user.email,
            error: emailError
        });
        // Don't fail verification if welcome email fails
    }

    logger.info('Email verified', { userId: user.id });

    return { message: 'Email verified successfully', isVerified: true };
};

export interface ResendVerificationEmailInput {
    email: string;
}

export const resendVerificationEmail = async (input: ResendVerificationEmailInput) => {
    const prisma = getDatabaseClient();
    const normalizedEmail = normalizeEmail(input.email);

    const user = await prisma.user.findUnique({
        where: { email: normalizedEmail }
    });

    // Always return success to prevent email enumeration
    if (!user) {
        return { message: 'If the email exists, a verification link has been sent' };
    }

    if (user.isVerified) {
        return { message: 'Email already verified' };
    }

    // Generate new signed verification token (24-hour expiration)
    const verificationToken = createVerificationToken(user.id, normalizedEmail);
    const verificationTokenHash = toTokenHash(verificationToken);
    const verificationTokenExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    await prisma.user.update({
        where: { id: user.id },
        data: {
            verificationToken: verificationTokenHash,
            verificationTokenExpires
        }
    });

    // Send verification email
    try {
        await emailService.sendVerificationEmail(normalizedEmail, verificationToken);
    } catch (emailError) {
        logger.warn('Failed to send verification email:', {
            userId: user.id,
            email: normalizedEmail,
            error: emailError
        });
    }

    return { message: 'If the email exists, a verification link has been sent' };
};

export interface ForgotPasswordInput {
    email: string;
}

export const forgotPassword = async (input: ForgotPasswordInput) => {
    const prisma = getDatabaseClient();
    const normalizedEmail = normalizeEmail(input.email);
    
    const user = await prisma.user.findUnique({
        where: { email: normalizedEmail }
    });
    
    // Always return success to prevent email enumeration
    if (!user) {
        return { message: 'If the email exists, a reset link has been sent' };
    }
    
    // Generate password reset token
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = toTokenHash(resetToken);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
    
    await prisma.user.update({
        where: { id: user.id },
        data: {
            passwordResetToken: resetTokenHash,
            passwordResetExpires: expiresAt
        }
    });
    
    // Send password reset email
    try {
        await emailService.sendPasswordResetEmail(normalizedEmail, resetToken);
    } catch (emailError) {
        logger.warn('Failed to send password reset email', {
            userId: user.id,
            email: normalizedEmail,
            error: emailError
        });
        // Don't fail if email fails
    }

    logger.info('Password reset requested', { userId: user.id });
    
    return { message: 'If the email exists, a reset link has been sent' };
};

export interface ResetPasswordInput {
    token: string;
    newPassword: string;
}

export const resetPassword = async (input: ResetPasswordInput) => {
    const prisma = getDatabaseClient();
    const tokenHash = toTokenHash(input.token);
    
    const user = await prisma.user.findFirst({
        where: {
            passwordResetToken: tokenHash
        }
    });
    
    if (!user) {
        throw new HttpError(400, 'Invalid reset token');
    }
    
    if (!user.passwordResetExpires || user.passwordResetExpires.getTime() <= Date.now()) {
        throw new HttpError(400, 'Reset token has expired');
    }
    
    const passwordHash = await bcrypt.hash(input.newPassword, BCRYPT_ROUNDS);
    
    await prisma.user.update({
        where: { id: user.id },
        data: {
            passwordHash,
            passwordResetToken: null,
            passwordResetExpires: null
        }
    });
    
    return { message: 'Password reset successfully' };
};

// ─── Two-Factor Authentication (TOTP) Flow (#1431) ──────────────────────────

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const base32Encode = (buffer: Buffer): string => {
    let bits = 0;
    let value = 0;
    let output = '';

    for (let i = 0; i < buffer.length; i++) {
        value = (value << 8) | buffer[i];
        bits += 8;

        while (bits >= 5) {
            output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }

    if (bits > 0) {
        output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }

    return output;
};

export const base32Decode = (input: string): Buffer => {
    const cleaned = input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
    let bits = 0;
    let value = 0;
    const output: number[] = [];

    for (let i = 0; i < cleaned.length; i++) {
        const index = BASE32_ALPHABET.indexOf(cleaned[i]);
        if (index === -1) {
            continue;
        }
        value = (value << 5) | index;
        bits += 5;

        if (bits >= 8) {
            output.push((value >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }

    return Buffer.from(output);
};

export const generateTotpSecret = (): string => {
    return base32Encode(crypto.randomBytes(20));
};

export const generateTotpUri = (
    secret: string,
    accountName: string,
    issuer: string = 'ArenaX'
): string => {
    const encodedIssuer = encodeURIComponent(issuer);
    const encodedAccount = encodeURIComponent(accountName);
    return `otpauth://totp/${encodedIssuer}:${encodedAccount}?secret=${secret}&issuer=${encodedIssuer}&algorithm=SHA1&digits=6&period=30`;
};

export const computeTotpCode = (secret: string, counter: number): string => {
    const key = base32Decode(secret);
    const counterBuf = Buffer.alloc(8);
    counterBuf.writeBigInt64BE(BigInt(counter));

    const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const codeNum =
        ((hmac[offset] & 0x7f) << 24) |
        ((hmac[offset + 1] & 0xff) << 16) |
        ((hmac[offset + 2] & 0xff) << 8) |
        (hmac[offset + 3] & 0xff);

    return (codeNum % 1000000).toString().padStart(6, '0');
};

export const verifyTotpCode = (secret: string, code: string, window: number = 1): boolean => {
    if (!code || code.length !== 6) {
        return false;
    }
    const currentCounter = Math.floor(Date.now() / 1000 / 30);
    for (let step = -window; step <= window; step++) {
        if (computeTotpCode(secret, currentCounter + step) === code) {
            return true;
        }
    }
    return false;
};

export const generateBackupCodes = (count: number = 8): string[] => {
    const codes: string[] = [];
    for (let i = 0; i < count; i++) {
        codes.push(crypto.randomBytes(5).toString('hex').toUpperCase());
    }
    return codes;
};

export interface TwoFactorData {
    enabled: boolean;
    secret?: string;
    pendingSecret?: string;
    backupCodes: string[];
}

const twoFactorStore = new Map<string, TwoFactorData>();

export const getTwoFactorData = (userId: string): TwoFactorData | undefined => {
    return twoFactorStore.get(userId);
};

export const getOrCreateTwoFactorData = (userId: string): TwoFactorData => {
    let data = twoFactorStore.get(userId);
    if (!data) {
        data = {
            enabled: false,
            backupCodes: []
        };
        twoFactorStore.set(userId, data);
    }
    return data;
};

// In-memory store for pending 2FA login challenge tokens (expires in 5 minutes)
const temp2FATokenStore = new Map<string, { userId: string; expiresAt: number }>();

export const createTemp2FAToken = (userId: string): string => {
    const token = crypto.randomBytes(32).toString('hex');
    temp2FATokenStore.set(token, {
        userId,
        expiresAt: Date.now() + 5 * 60 * 1000
    });
    return token;
};

export const verifyTemp2FAToken = (token: string): string | null => {
    const entry = temp2FATokenStore.get(token);
    if (!entry) {
        return null;
    }
    if (Date.now() > entry.expiresAt) {
        temp2FATokenStore.delete(token);
        return null;
    }
    return entry.userId;
};

export const consumeTemp2FAToken = (token: string): void => {
    temp2FATokenStore.delete(token);
};

export const enroll2FA = async (userId: string) => {
    const prisma = getDatabaseClient();
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
        throw new HttpError(404, 'User not found');
    }

    const secret = generateTotpSecret();
    const uri = generateTotpUri(secret, user.email, 'ArenaX');

    const twoFactor = getOrCreateTwoFactorData(userId);
    twoFactor.pendingSecret = secret;

    return {
        secret,
        uri,
        qrCodeUrl: uri
    };
};

export const verifyAndEnable2FA = async (userId: string, code: string) => {
    const twoFactor = getTwoFactorData(userId);
    if (!twoFactor || !twoFactor.pendingSecret) {
        throw new HttpError(400, 'No pending 2FA enrollment found. Please enroll first.');
    }

    const isValid = verifyTotpCode(twoFactor.pendingSecret, code.trim());
    if (!isValid) {
        throw new HttpError(400, 'Invalid 6-digit TOTP code');
    }

    twoFactor.enabled = true;
    twoFactor.secret = twoFactor.pendingSecret;
    twoFactor.pendingSecret = undefined;
    const backupCodes = generateBackupCodes(8);
    twoFactor.backupCodes = [...backupCodes];

    logger.info('2FA enabled for user', { userId });

    return {
        enabled: true,
        backupCodes,
        message: 'Two-factor authentication enabled successfully'
    };
};

export interface Login2FAInput {
    tempToken: string;
    code: string;
}

export const login2FA = async (input: Login2FAInput) => {
    const userId = verifyTemp2FAToken(input.tempToken);
    if (!userId) {
        throw new HttpError(401, 'Invalid or expired temporary 2FA token');
    }

    const prisma = getDatabaseClient();
    const user = await prisma.user.findUnique({
        where: { id: userId }
    });
    if (!user) {
        throw new HttpError(404, 'User not found');
    }

    const twoFactor = getTwoFactorData(userId);
    if (!twoFactor || !twoFactor.enabled || !twoFactor.secret) {
        throw new HttpError(400, '2FA is not enabled for this account');
    }

    const cleanedCode = input.code.trim();
    const isTotpValid = verifyTotpCode(twoFactor.secret, cleanedCode);

    if (!isTotpValid) {
        // Check backup codes
        const codeUpper = cleanedCode.toUpperCase();
        const backupIndex = twoFactor.backupCodes.findIndex(
            (bc) => bc.toUpperCase() === codeUpper
        );
        if (backupIndex !== -1) {
            // Backup code used once each (#1431)
            twoFactor.backupCodes.splice(backupIndex, 1);
            logger.info('Backup code used for 2FA login', { userId });
        } else {
            throw new HttpError(400, 'Invalid 2FA code or backup code');
        }
    }

    consumeTemp2FAToken(input.tempToken);

    const tokens = await issueSessionTokens(user);
    logger.info('User logged in with 2FA', { userId: user.id, username: user.username });

    return {
        user: mapUserToSafeUser(user),
        tokens: {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            accessTokenTtl: authConfig.accessTokenTtl,
            refreshTokenTtl: authConfig.refreshTokenTtl
        }
    };
};
