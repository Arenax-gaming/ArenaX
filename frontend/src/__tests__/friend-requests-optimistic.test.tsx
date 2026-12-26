import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FriendRequestButton } from '@/components/social/FriendRequestButton';
import { api } from '@/lib/api';
import {
  applyOptimisticFriendAction,
  rollbackOptimisticFriendAction,
  setOptimisticSocialSnapshot,
  type OptimisticSocialSnapshot,
} from '@/hooks/useFriendRequests';

const empty: OptimisticSocialSnapshot = {
  statuses: {},
  acceptedRequestIds: {},
  removedRequestIds: {},
  friendCountDelta: 0,
};

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  setOptimisticSocialSnapshot(empty);
  jest.restoreAllMocks();
});

describe('optimistic friend state', () => {
  it('applies and rolls back send / accept actions with friend-count delta', () => {
    const sent = applyOptimisticFriendAction(empty, { type: 'send', userId: 'u1' });
    expect(sent.statuses.u1).toBe('requested');
    expect(rollbackOptimisticFriendAction(sent, { type: 'send', userId: 'u1' }).statuses.u1).toBeUndefined();

    const accepted = applyOptimisticFriendAction(sent, {
      type: 'accept',
      requestId: 'r1',
      fromUserId: 'u1',
    });
    expect(accepted.statuses.u1).toBe('friends');
    expect(accepted.acceptedRequestIds.r1).toBe(true);
    expect(accepted.friendCountDelta).toBe(1);

    const reverted = rollbackOptimisticFriendAction(accepted, {
      type: 'accept',
      requestId: 'r1',
      fromUserId: 'u1',
    });
    expect(reverted.friendCountDelta).toBe(0);
    expect(reverted.acceptedRequestIds.r1).toBeUndefined();
  });

  it('flips Add Friend -> Request Sent immediately and rolls back on API failure', async () => {
    const addFriend = jest.spyOn(api, 'addFriend').mockRejectedValue(new Error('Network error'));
    renderWithClient(<FriendRequestButton userId="u2" username="Alice" />);

    fireEvent.click(screen.getByRole('button', { name: /send friend request to alice/i }));
    expect(screen.getByText('Request Sent')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('Add Friend')).toBeTruthy();
    });
    expect(addFriend).toHaveBeenCalledWith('u2');
  });

  it('shows Friends for an established friendship', () => {
    renderWithClient(<FriendRequestButton userId="u3" initialStatus="friends" />);
    expect(screen.getByText('Friends')).toBeTruthy();
  });
});
