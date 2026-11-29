import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import FollowButton from '../components/profile/FollowButton.jsx';

describe('FollowButton Follow / Follow Back / Requested / Following states', () => {
  test('renders Follow Back when target already follows viewer and triggers onFollow', () => {
    const onFollow = jest.fn();
    render(<FollowButton isFollowing={false} isFollower={true} onFollow={onFollow} />);
    const btn = screen.getByRole('button', { name: 'Follow Back' });
    expect(btn).toBeInTheDocument();
    fireEvent.click(btn);
    expect(onFollow).toHaveBeenCalledTimes(1);
  });

  test('renders Follow when not a follower and Requested when pending', () => {
    const onCancel = jest.fn();
    const { rerender } = render(<FollowButton isFollowing={false} isFollower={false} />);
    expect(screen.getByRole('button', { name: 'Follow' })).toBeInTheDocument();

    rerender(<FollowButton isFollowing={false} isFollower={true} requested={true} onCancelRequest={onCancel} />);
    const reqBtn = screen.getByRole('button', { name: 'Requested - Click to withdraw request' });
    fireEvent.click(reqBtn);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  test('renders Following when already following and triggers onUnfollow', () => {
    const onUnfollow = jest.fn();
    render(<FollowButton isFollowing={true} isFollower={true} onUnfollow={onUnfollow} />);
    const btn = screen.getByRole('button', { name: 'Following - Click to unfollow' });
    expect(btn).toBeInTheDocument();
    fireEvent.click(btn);
    expect(onUnfollow).toHaveBeenCalledTimes(1);
  });
});
