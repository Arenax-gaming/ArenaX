import React, { useState } from 'react';
import { OptimisedImage } from '@/components/atoms/OptimisedImage';
import Link from 'next/link';
import { PublicProfile } from '../../types/profile';
import { PlayerReputationBadge } from './ReputationBadge';
import { Button } from '../ui/Button';
import { Card, CardContent } from '../ui/Card';
import { 
  Settings, 
  UserPlus, 
  UserMinus, 
  MessageCircle, 
  Share2, 
  Users,
  Trophy, 
  Calendar,
  MapPin,
  ExternalLink,
  Twitter,
  Github,
  Twitch,
  Copy,
  Check,
  BadgeCheck
} from 'lucide-react';
import { LINKED_ACCOUNTS_STORAGE_KEY } from '../../hooks/useSettings';
import { useOptimisticFriendCount, useOptimisticSocial } from '@/hooks/useFriendRequests';

interface ProfileHeaderProps {
  user: PublicProfile;
  isOwner: boolean;
  friendshipStatus: 'none' | 'pending' | 'friends';
  onAddFriend?: () => void;
  onRemoveFriend?: () => void;
  onMessage?: () => void;
  /** Server-known friend count; optimistic accept/decline deltas are applied on top. */
  friendCount?: number;
}

export function ProfileHeader({
  user,
  isOwner,
  friendshipStatus,
  onAddFriend,
  onRemoveFriend,
  onMessage,
  friendCount,
}: ProfileHeaderProps) {
  const [copied, setCopied] = useState(false);
  const optimisticFriendCount = useOptimisticFriendCount(friendCount ?? 0);
  const social = useOptimisticSocial();

  // Platform verification badge (#1710): server-provided linked accounts, or
  // the owner's locally cached links from settings.
  const [ownerLinkedCount, setOwnerLinkedCount] = useState(0);
  React.useEffect(() => {
    if (!isOwner || typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(LINKED_ACCOUNTS_STORAGE_KEY);
      setOwnerLinkedCount(raw ? (JSON.parse(raw) as unknown[]).length : 0);
    } catch {
      setOwnerLinkedCount(0);
    }
  }, [isOwner]);
  const isPlatformVerified = user.linkedAccounts !== undefined
    ? user.linkedAccounts.length > 0
    : ownerLinkedCount > 0;
  
  const joinDate = new Date(user.createdAt).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
  });

  const handleShare = async () => {
    const url = `${window.location.origin}/profile/${user.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      // Fallback for older browsers
      const textArea = document.createElement('textarea');
      textArea.value = url;
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const getRankColor = (rank: number) => {
    if (rank <= 10) return 'text-yellow-500';
    if (rank <= 100) return 'text-orange-500';
    if (rank <= 1000) return 'text-primary';
    return 'text-muted-foreground';
  };

  const getEloTier = (elo: number) => {
    if (elo >= 2400) return { tier: 'Grandmaster', color: 'text-purple-500' };
    if (elo >= 2200) return { tier: 'Master', color: 'text-destructive' };
    if (elo >= 2000) return { tier: 'Diamond', color: 'text-primary' };
    if (elo >= 1800) return { tier: 'Platinum', color: 'text-cyan-500' };
    if (elo >= 1600) return { tier: 'Gold', color: 'text-yellow-500' };
    if (elo >= 1400) return { tier: 'Silver', color: 'text-muted-foreground' };
    return { tier: 'Bronze', color: 'text-orange-600' };
  };

  const eloTier = getEloTier(user.elo);

  return (
    <div className="relative">
      {/* Banner Background */}
      <div 
        className="h-48 w-full rounded-t-lg bg-gradient-to-r from-blue-600 via-purple-600 to-blue-800 relative overflow-hidden"
        style={{
          backgroundImage: user.customization?.banner !== 'default' 
            ? `url(/banners/${user.customization.banner}.jpg)` 
            : undefined
        }}
      >
        <div className="absolute inset-0 bg-black/20" />
        
        {/* Action buttons overlay */}
        <div className="absolute top-4 right-4 flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={handleShare}
            className="bg-white/10 backdrop-blur-sm border-white/20 text-white hover:bg-white/20"
          >
            {copied ? <Check className="h-4 w-4" /> : <Share2 className="h-4 w-4" />}
          </Button>
          
          {isOwner && (
            <Link href="/profile/settings">
              <Button
                variant="outline"
                size="sm"
                className="bg-white/10 backdrop-blur-sm border-white/20 text-white hover:bg-white/20"
              >
                <Settings className="h-4 w-4" />
              </Button>
            </Link>
          )}
        </div>
      </div>

      {/* Profile Content */}
      <Card className="relative -mt-24 mx-4 mb-0 rounded-t-none">
        <CardContent className="pt-20 pb-6">
          {/* Avatar */}
          <div className="absolute -top-16 left-6">
            <div className="relative">
              {user.avatar ? (
                <OptimisedImage
                  variant="avatar"
                  src={user.avatar}
                  alt={`${user.username}'s avatar`}
                  width={128}
                  height={128}
                  className="rounded-full object-cover border-4 border-white shadow-lg"
                />
              ) : (
                <div
                  className="w-32 h-32 rounded-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center text-white text-4xl font-bold border-4 border-white shadow-lg"
                  aria-label={`${user.username}'s avatar`}
                >
                  {user.username.charAt(0).toUpperCase()}
                </div>
              )}
              
              {/* Online indicator */}
              <span
                className={`absolute bottom-2 right-2 w-6 h-6 rounded-full border-4 border-white shadow-md ${
                  user.isOnline ? 'bg-success' : 'bg-gray-400'
                }`}
                aria-label={user.isOnline ? 'Online' : 'Offline'}
                data-testid="online-indicator"
                data-online={user.isOnline}
              />
            </div>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
            {/* User Info */}
            <div className="flex-1 min-w-0">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-3">
                <h1 className="text-3xl font-bold truncate">{user.username}</h1>
                {isPlatformVerified && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-1 text-xs font-medium text-primary"
                    title="Linked a verified gaming platform account"
                    data-testid="profile-verified-badge"
                  >
                    <BadgeCheck className="h-3.5 w-3.5" />
                    Verified
                  </span>
                )}
                <div className="flex items-center gap-2">
                  <PlayerReputationBadge userId={user.id} />
                  <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${eloTier.color} bg-current/10`}>
                    <Trophy className="h-3 w-3 mr-1" />
                    {eloTier.tier}
                  </span>
                  {user.isOnline && (
                    <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium text-success bg-success-muted">
                      Online
                    </span>
                  )}
                </div>
              </div>

              {/* Stats Row */}
              <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground mb-4">
                <span className={`flex items-center gap-1 font-medium ${getRankColor(user.globalRank)}`}>
                  <Trophy className="h-4 w-4" />
                  Rank #{user.globalRank.toLocaleString()}
                </span>
                <span className="flex items-center gap-1 font-medium">
                  <span className="w-4 h-4 rounded bg-gradient-to-r from-yellow-400 to-orange-500 flex items-center justify-center text-xs">⚡</span>
                  {user.elo.toLocaleString()} ELO
                </span>
                <span className="flex items-center gap-1">
                  <Calendar className="h-4 w-4" />
                  Joined {joinDate}
                </span>
                {(friendCount !== undefined || social.friendCountDelta !== 0) && (
                  <span className="flex items-center gap-1" data-testid="profile-friend-count">
                    <Users className="h-4 w-4" />
                    {optimisticFriendCount} {optimisticFriendCount === 1 ? 'Friend' : 'Friends'}
                  </span>
                )}
              </div>

              {/* Bio */}
              {user.bio && (
                <p className="text-sm text-muted-foreground mb-4 max-w-2xl leading-relaxed">
                  {user.bio}
                </p>
              )}

              {/* Social Links */}
              {user.socialLinks && Object.values(user.socialLinks).some(link => link) && (
                <div className="flex flex-wrap gap-2 mb-4">
                  {user.socialLinks.twitter && (
                    <a
                      href={user.socialLinks.twitter}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium bg-blue-100 text-info hover:bg-blue-200 transition-colors"
                    >
                      <Twitter className="h-3 w-3" aria-hidden="true" />
                      Twitter
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      <span className="sr-only">(opens in new tab)</span>
                    </a>
                  )}
                  {user.socialLinks.discord && (
                    <a
                      href={user.socialLinks.discord}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium bg-indigo-100 text-indigo-700 hover:bg-indigo-200 transition-colors"
                    >
                      <span className="w-3 h-3 bg-indigo-500 rounded-full" aria-hidden="true" />
                      Discord
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      <span className="sr-only">(opens in new tab)</span>
                    </a>
                  )}
                  {user.socialLinks.twitch && (
                    <a
                      href={user.socialLinks.twitch}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium bg-purple-100 text-purple-700 hover:bg-purple-200 transition-colors"
                    >
                      <Twitch className="h-3 w-3" aria-hidden="true" />
                      Twitch
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      <span className="sr-only">(opens in new tab)</span>
                    </a>
                  )}
                  {user.socialLinks.github && (
                    <a
                      href={user.socialLinks.github}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium bg-muted text-foreground/70 hover:bg-muted/80 transition-colors"
                    >
                      <Github className="h-3 w-3" aria-hidden="true" />
                      GitHub
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      <span className="sr-only">(opens in new tab)</span>
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row gap-2 lg:flex-col">
              {isOwner ? (
                <>
                  <Link href="/profile/edit">
                    <Button variant="default" className="w-full sm:w-auto">
                      Edit Profile
                    </Button>
                  </Link>
                  <Link href="/profile/settings">
                    <Button variant="outline" className="w-full sm:w-auto">
                      <Settings className="h-4 w-4 mr-2" />
                      Settings
                    </Button>
                  </Link>
                </>
              ) : (
                <>
                  {friendshipStatus === 'none' && (
                    <Button onClick={onAddFriend} className="w-full sm:w-auto">
                      <UserPlus className="h-4 w-4 mr-2" />
                      Add Friend
                    </Button>
                  )}
                  {friendshipStatus === 'pending' && (
                    <Button variant="outline" disabled className="w-full sm:w-auto">
                      <UserPlus className="h-4 w-4 mr-2" />
                      Request Sent
                    </Button>
                  )}
                  {friendshipStatus === 'friends' && (
                    <>
                      <Button onClick={onMessage} className="w-full sm:w-auto">
                        <MessageCircle className="h-4 w-4 mr-2" />
                        Message
                      </Button>
                      <Button variant="outline" onClick={onRemoveFriend} className="w-full sm:w-auto">
                        <UserMinus className="h-4 w-4 mr-2" />
                        Remove Friend
                      </Button>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
