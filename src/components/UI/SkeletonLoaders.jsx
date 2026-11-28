// src/components/UI/SkeletonLoaders.jsx
//
// Lightweight, non-intrusive loaders adhering strictly to the TopAppLoadingBanner design.
// Zero screen-covering skeletons, zero layout interference.

import { TopAppLoadingBanner } from "../Navigation/RouteProgressBar.jsx";
import { cn } from "../../lib/utils";

export function StoriesSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} label="Loading stories..." />;
}

/**
 * Row-shaped skeleton for list/inbox surfaces (notifications, connections,
 * search results). Matches the avatar + two-line row layout those screens use,
 * so the first paint has the same geometry as the loaded content and does not
 * shift when the real rows arrive.
 */
export function ListRowsSkeleton({ className = "" }) {
  return (
    <div className={cn("w-full", className)} role="status" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <TopAppLoadingBanner isAnimating={true} />
    </div>
  );
}

export function PostSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} label="Refreshing feed..." />;
}

export function HomeScreenSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} label="Loading fresh feed..." />;
}

export function FeedSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} label="Refreshing feed..." />;
}

export function CreatePostSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} label="Preparing creator studio..." />;
}

export function ProfileSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} label="Loading profile..." />;
}

export function ChatSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} label="Loading chats..." />;
}

export function VideosScreenSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} label="Loading sparks..." />;
}

export function PostScreenSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} label="Loading post..." />;
}

export function GenericScreenSkeleton() {
  return <TopAppLoadingBanner isAnimating={true} />;
}

export function RouteFallback() {
  return <TopAppLoadingBanner isAnimating={true} />;
}

export default {
  StoriesSkeleton,
  ListRowsSkeleton,
  PostSkeleton,
  HomeScreenSkeleton,
  FeedSkeleton,
  CreatePostSkeleton,
  ProfileSkeleton,
  ChatSkeleton,
  VideosScreenSkeleton,
  PostScreenSkeleton,
  GenericScreenSkeleton,
  RouteFallback,
};
