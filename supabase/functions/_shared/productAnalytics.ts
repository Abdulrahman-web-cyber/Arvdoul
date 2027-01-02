// supabase/functions/_shared/productAnalytics.ts
//
// The authoritative product-event contract and writer. `user_events` remains
// the client-personalisation signal; these rows are service-role only and are
// written only after a handler verifies the underlying domain document.
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export const PRODUCT_ANALYTICS_TIMEZONE = 'Africa/Lagos';

export const PRODUCT_EVENT_TYPES = [
  'registration_completed',
  'profile_completed',
  'referral_attributed',
  'referral_received',
  'post_created',
  'vibe_created',
  'comment_created',
  'conversation_started',
  'meaningful_message_sent',
  'community_joined',
  'live_session_attended',
  'creator_followed',
  'content_saved',
  'creator_interaction',
] as const;

export type ProductEventType = typeof PRODUCT_EVENT_TYPES[number];

const PRODUCT_EVENT_TYPE_SET = new Set<string>(PRODUCT_EVENT_TYPES);

// A meaningful event is an action another person can observe. Opening the app,
// receiving a notification, registering and completing a profile are not
// retention by themselves.
export const MEANINGFUL_PRODUCT_EVENT_TYPES = [
  'post_created',
  'vibe_created',
  'comment_created',
  'conversation_started',
  'meaningful_message_sent',
  'community_joined',
  'live_session_attended',
  'creator_followed',
  'content_saved',
  'creator_interaction',
] as const;

const MEANINGFUL_EVENT_SET = new Set<string>(MEANINGFUL_PRODUCT_EVENT_TYPES);

// These events are written only inside a server handler that already proved the
// action. A client callable must never mint them.
export const SERVER_ONLY_PRODUCT_EVENT_TYPES = new Set<string>([
  'referral_attributed',
  'referral_received',
  'live_session_attended',
  'vibe_created',
  'community_joined',
]);

export function isProductEventType(value: unknown): value is ProductEventType {
  return typeof value === 'string' && PRODUCT_EVENT_TYPE_SET.has(value);
}

export function isMeaningfulProductEvent(value: unknown): boolean {
  return typeof value === 'string' && MEANINGFUL_EVENT_SET.has(value);
}

function safePart(value: unknown, max = 128): string {
  return String(value ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_.:@/-]/g, '_')
    .slice(0, max);
}

export function buildProductEventKey(
  eventType: ProductEventType,
  userId: string,
  { targetType, targetId, scope }: { targetType?: string | null; targetId?: string | null; scope?: string | null } = {},
): string {
  return [
    safePart(eventType, 64),
    safePart(userId, 128),
    safePart(targetType, 40),
    safePart(targetId, 200),
    safePart(scope, 40),
  ].join(':').slice(0, 300);
}

export interface RecordProductEventInput {
  userId: string;
  eventType: ProductEventType;
  targetType?: string | null;
  targetId?: string | null;
  scope?: string | null;
  eventKey?: string;
  properties?: Record<string, unknown>;
  source?: 'server_verified' | 'server_backfill';
}

export interface RecordProductEventResult {
  recorded: boolean;
  duplicate: boolean;
  eventId: string | null;
  occurredAt: string | null;
}

/**
 * Record one verified event. Analytics is deliberately best-effort: a database
 * blip must never turn a successful post/like/message into a user-facing error.
 */
export async function recordProductEvent(
  supabase: SupabaseClient,
  input: RecordProductEventInput,
): Promise<RecordProductEventResult | null> {
  if (!isProductEventType(input.eventType) || !input.userId) return null;
  const eventKey = input.eventKey || buildProductEventKey(input.eventType, input.userId, input);
  try {
    const { data, error } = await supabase.rpc('arvdoul_record_product_event', {
      p_event_key: eventKey,
      p_user_id: input.userId,
      p_event_type: input.eventType,
      p_target_type: input.targetType || null,
      p_target_id: input.targetId || null,
      p_properties: input.properties || {},
      p_source: input.source || 'server_verified',
    });
    if (error) {
      console.warn('product event write failed', {
        eventType: input.eventType,
        code: error.code,
        message: error.message?.slice(0, 200),
      });
      return null;
    }
    const row = Array.isArray(data) ? data[0] : data;
    return {
      recorded: row?.recorded === true,
      duplicate: row?.recorded === false,
      eventId: row?.event_id || null,
      occurredAt: row?.occurred_at || null,
    };
  } catch (error) {
    console.warn('product event write threw', {
      eventType: input.eventType,
      message: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
    });
    return null;
  }
}

export function lagosDateKey(value: Date | string | number = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PRODUCT_ANALYTICS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  if (!year || !month || !day) return '';
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

export function isCohortObserved(cohortDate: string, dayNumber: number, today = lagosDateKey()): boolean {
  const target = addDaysToDateKey(cohortDate, dayNumber);
  return Boolean(target) && target <= today;
}

export function retentionRate(retainedUsers: number, cohortSize: number, observed: boolean): number | null {
  if (!observed || !Number.isFinite(cohortSize) || cohortSize <= 0) return null;
  return Math.round((Number(retainedUsers) / cohortSize) * 10000) / 100;
}
