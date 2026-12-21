import { Request, Response, NextFunction } from 'express';
import { HttpError } from '../utils/http-error';

/** Roles that are considered administrative and therefore cannot be impersonated. */
export const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN'] as const;

export const isAdminRole = (role?: string | null): boolean =>
    !!role && (ADMIN_ROLES as readonly string[]).includes(role.toUpperCase());

/** Allows the request through only for SUPER_ADMIN users. */
export const requireSuperAdmin = (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
        return next(new HttpError(401, 'Unauthorized'));
    }
    if (req.user.role !== 'SUPER_ADMIN') {
        return next(new HttpError(403, 'Only SUPER_ADMIN users can perform this action'));
    }
    return next();
};
