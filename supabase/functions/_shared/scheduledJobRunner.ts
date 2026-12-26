import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

type AnySupabaseClient = SupabaseClient<any, any, any>;

export interface ScheduledJobClaim {
  jobName: string;
  claimToken: string;
  scheduleExpr: string;
}

function nextCronRun(scheduleExpr: string, from: Date): Date {
  const minuteInterval = scheduleExpr.match(/^\*\/(\d+) \* \* \* \*$/);
  if (scheduleExpr === '* * * * *') {
    return new Date(Date.UTC(
      from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(),
      from.getUTCHours(), from.getUTCMinutes() + 1, 0, 0,
    ));
  }
  if (scheduleExpr === '0 * * * *') {
    return new Date(Date.UTC(
      from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(),
      from.getUTCHours() + 1, 0, 0, 0,
    ));
  }
  if (minuteInterval) {
    const interval = Number(minuteInterval[1]);
    if (!Number.isInteger(interval) || interval < 1 || interval > 59) {
      throw new Error(`Unsupported scheduled job interval: ${scheduleExpr}`);
    }
    const nextMinute = Math.floor(from.getUTCMinutes() / interval) * interval + interval;
    return new Date(Date.UTC(
      from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(),
      from.getUTCHours(), nextMinute, 0, 0,
    ));
  }
  const hourInterval = scheduleExpr.match(/^0 \*\/(\d+) \* \* \*$/);
  if (hourInterval) {
    const interval = Number(hourInterval[1]);
    if (!Number.isInteger(interval) || interval < 1 || interval > 23) {
      throw new Error(`Unsupported scheduled job hour interval: ${scheduleExpr}`);
    }
    const nextHour = Math.floor(from.getUTCHours() / interval) * interval + interval;
    return new Date(Date.UTC(
      from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(),
      nextHour, 0, 0, 0,
    ));
  }
  const dailyAt = scheduleExpr.match(/^0 (\d{1,2}) \* \* \*$/);
  if (dailyAt) {
    const hour = Number(dailyAt[1]);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      throw new Error(`Unsupported scheduled job hour: ${scheduleExpr}`);
    }
    const next = new Date(Date.UTC(
      from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), hour, 0, 0, 0,
    ));
    if (next.getTime() <= from.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    return next;
  }
  throw new Error(`Unsupported scheduled_jobs.schedule_expr: ${scheduleExpr}`);
}

export async function claimScheduledJob(
  supabase: AnySupabaseClient,
  jobName: string,
  now = new Date(),
  leaseMs = 10 * 60 * 1000,
): Promise<ScheduledJobClaim | null> {
  const { data: job, error: readError } = await supabase
    .from('scheduled_jobs')
    .select('job_name, schedule_expr, enabled, next_run_at, lock_token, locked_until')
    .eq('job_name', jobName)
    .maybeSingle();

  if (readError) throw new Error(`Scheduled job lookup failed for ${jobName}: ${readError.message}`);
  if (!job || job.enabled !== true) return null;

  const nowMs = now.getTime();
  const leaseExpired = !job.locked_until || Date.parse(String(job.locked_until)) <= nowMs;
  const scheduleDue = !job.next_run_at || Date.parse(String(job.next_run_at)) <= nowMs;
  if (!leaseExpired || (!scheduleDue && !job.lock_token)) return null;

  const claimToken = crypto.randomUUID();
  const nextRunAt = nextCronRun(String(job.schedule_expr), now).toISOString();
  let update = supabase
    .from('scheduled_jobs')
    .update({
      next_run_at: nextRunAt,
      last_run_at: now.toISOString(),
      lock_token: claimToken,
      locked_until: new Date(nowMs + Math.max(60_000, leaseMs)).toISOString(),
      last_error: null,
    })
    .eq('job_name', jobName)
    .eq('enabled', true);

  update = job.next_run_at
    ? update.eq('next_run_at', job.next_run_at)
    : update.is('next_run_at', null);
  update = job.locked_until
    ? update.lte('locked_until', now.toISOString())
    : update.is('locked_until', null);

  const { data: claimed, error: claimError } = await update
    .select('job_name')
    .maybeSingle();

  if (claimError) throw new Error(`Scheduled job claim failed for ${jobName}: ${claimError.message}`);
  if (!claimed) return null;

  return { jobName, claimToken, scheduleExpr: String(job.schedule_expr) };
}

export async function completeScheduledJob(
  supabase: AnySupabaseClient,
  claim: ScheduledJobClaim,
  status: 'ok' | 'partial' | 'failed' | 'skipped',
  summary: Record<string, unknown>,
  errorMessage: string | null = null,
): Promise<void> {
  const { data, error } = await supabase
    .from('scheduled_jobs')
    .update({
      last_status: status,
      last_summary: summary,
      last_error: errorMessage ? errorMessage.slice(0, 500) : null,
      locked_until: null,
      lock_token: null,
      updated_at: new Date().toISOString(),
    })
    .eq('job_name', claim.jobName)
    .eq('lock_token', claim.claimToken)
    .select('job_name')
    .maybeSingle();

  if (error) throw new Error(`Scheduled job completion failed for ${claim.jobName}: ${error.message}`);
  if (!data) throw new Error(`Scheduled job lease was lost before completion: ${claim.jobName}`);
}
