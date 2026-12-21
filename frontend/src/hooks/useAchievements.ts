import { useQuery, useMutation } from '@tanstack/react-query'
import {
  Achievement,
  PlayerAchievementsResponse,
  AchievementStats,
  AchievementUnlockedEvent,
  ShareAchievementResponse,
} from '@/types/achievement'
import { API_BASE } from '@/lib/constants'
import { api } from '@/lib/api'
import { useNotifications } from '@/contexts/NotificationContext'

export const useAchievements = () => {
  return useQuery({
    queryKey: ['achievements'],
    queryFn: () => api.getAchievements(),
  })
}

export const usePlayerAchievements = (playerId: string) => {
  return useQuery({
    queryKey: ['playerAchievements', playerId],
    queryFn: () => api.getPlayerAchievements(playerId),
  })
}

export const useAchievementStats = (achievementId: string) => {
  return useQuery({
    queryKey: ['achievementStats', achievementId],
    queryFn: () => api.getAchievementStats(achievementId),
  })
}

export const useUpdateAchievementProgress = () => {
  return useMutation({
    mutationFn: ({ achievementId, progress }: { achievementId: string; progress: number }) =>
      api.updateAchievementProgress(achievementId, progress),
  })
}

export const useShareAchievement = () => {
  return useMutation({
    mutationFn: (achievementId: string) => api.shareAchievement(achievementId),
  })
}

export const useCheckAchievements = () => {
  const { addToast } = useNotifications()
  return useMutation({
    // Each unlock fires an achievement toast, which bursts rarity-scaled confetti.
    onSuccess: (events: AchievementUnlockedEvent[]) => {
      events.forEach((event) =>
        addToast({
          type: 'success',
          title: 'Achievement unlocked',
          message: `${event.achievementName} (+${event.points} pts)`,
          achievementRarity: event.rarity ?? 'common',
        }),
      )
    },
    mutationFn: ({
      eventType,
      eventData,
    }: {
      eventType: string
      eventData: Record<string, unknown>
    }) => api.checkAchievements(eventType, eventData),
  })
}
