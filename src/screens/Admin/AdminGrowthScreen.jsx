// src/screens/Admin/AdminGrowthScreen.jsx
//
// Retention and activation reporting. Every number comes from the
// server-authoritative product_events aggregates; this screen never derives
// retention from presence, notification delivery or app opens.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertCircle, CalendarDays, RefreshCw, TrendingUp, UserCheck, Users,
} from 'lucide-react';
import AdminNavHeader from '../../components/Admin/AdminNavHeader.jsx';
import { getAdminService } from '../../services/adminService.js';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const PERIODS = [7, 30, 90];

function formatDate(value) {
  if (!value) return 'Unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unavailable' : date.toLocaleString();
}

function formatDateKey(value) {
  if (!value) return 'Unavailable';
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric' });
}

function formatNumber(value) {
  if (value == null || value === '') return 'Unavailable';
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString() : 'Unavailable';
}

function formatPercent(value) {
  if (value == null || value === '') return 'Unavailable';
  return Number.isFinite(Number(value)) ? `${Number(value).toFixed(1)}%` : 'Unavailable';
}

function rate(numerator, denominator) {
  if (numerator == null || denominator == null || numerator === '' || denominator === '') return null;
  const n = Number(numerator);
  const d = Number(denominator);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0) return null;
  return Math.round((n / d) * 1000) / 10;
}

function StatCard({ label, value, hint, icon: Icon }) {
  return (
    <div className="arv-surface-card p-4">
      <div className="flex items-center gap-2 text-arv-ink-secondary text-xs font-medium">
        {Icon ? <Icon className="w-4 h-4" aria-hidden="true" /> : null}
        <span>{label}</span>
      </div>
      <p className="mt-2 text-2xl font-bold text-arv-ink">{value}</p>
      {hint ? <p className="mt-1 text-xs text-arv-ink-secondary">{hint}</p> : null}
    </div>
  );
}

function cohortMap(cohorts) {
  const byDate = new Map();
  for (const row of Array.isArray(cohorts) ? cohorts : []) {
    if (!row?.cohortDate) continue;
    const entry = byDate.get(row.cohortDate) || { cohortDate: row.cohortDate, cohortSize: null, days: {} };
    const size = row.cohortSize == null || row.cohortSize === '' ? null : Number(row.cohortSize);
    if (Number.isFinite(size)) {
      entry.cohortSize = entry.cohortSize == null ? size : Math.max(entry.cohortSize, size);
    }
    entry.days[row.dayNumber] = row;
    byDate.set(row.cohortDate, entry);
  }
  return [...byDate.values()].sort((a, b) => String(b.cohortDate).localeCompare(String(a.cohortDate)));
}

export default function AdminGrowthScreen() {
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [report, setReport] = useState(null);
  const [totalAccounts, setTotalAccounts] = useState(null);

  const load = useCallback(async (selectedDays, { refresh = false } = {}) => {
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const admin = getAdminService();
      const [growth, accounts] = await raceWithTimeout(
        Promise.all([
          admin.getGrowthReport(selectedDays),
          admin.count('users').catch(() => null),
        ]),
        15000,
        { timeoutError: 'The growth report took too long to load.' },
      );
      setReport(growth);
      setTotalAccounts(accounts);
    } catch (err) {
      setError(err?.message || 'Could not load the growth report.');
      setReport(null);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load(days);
  }, [days, load]);

  const summary = report?.summary || {};
  const coverage = report?.coverage || {};
  const daily = Array.isArray(report?.daily) ? report.daily : [];
  const cohorts = useMemo(() => cohortMap(report?.cohorts), [report?.cohorts]);
  const sources = Array.isArray(report?.acquisitionSources) ? report.acquisitionSources : [];
  const latestCohorts = cohorts.slice(0, 12);
  const maxMeaningful = Math.max(1, ...daily.map((row) => Number(row.meaningfulEvents) || 0));
  const activationRate = rate(summary.activatedUsers, summary.registeredUsers);
  const dauMau = rate(summary.dau, summary.mau);
  const latestObserved = (day) => cohorts.find((row) => row.days?.[day]?.observed);

  return (
    <div className="min-h-screen bg-arv-canvas">
      <AdminNavHeader
        title="Growth & Retention"
        subtitle="Server-verified activation, retention and acquisition"
        actions={(
          <button
            type="button"
            onClick={() => load(days, { refresh: true })}
            disabled={refreshing}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-arv-line text-xs font-medium text-arv-ink hover:bg-arv-surface-inset disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        )}
      />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <section className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-medium text-arv-ink-secondary">
              Reporting period: {report?.period?.from ? formatDateKey(report.period.from) : 'Unavailable'}
              {' – '}
              {report?.period?.to ? formatDateKey(report.period.to) : 'Unavailable'}
              {' · Africa/Lagos'}
            </p>
            <p className="text-xs text-arv-ink-secondary mt-1">
              Aggregates updated: {formatDate(coverage.lastAggregatedAt)}
              {coverage.firstEventDate ? ` · analytics coverage starts ${formatDateKey(coverage.firstEventDate)}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-1" role="group" aria-label="Reporting period">
            {PERIODS.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setDays(value)}
                aria-pressed={days === value}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                  days === value
                    ? 'border-[var(--arv-brand-violet)] bg-arv-surface-inset text-arv-ink'
                    : 'border-arv-line text-arv-ink-secondary hover:text-arv-ink'
                }`}
              >
                {value}d
              </button>
            ))}
          </div>
        </section>

        {loading ? (
          <div className="arv-surface-card p-8 text-sm text-arv-ink-secondary">Loading verified growth data…</div>
        ) : error ? (
          <div className="arv-surface-card p-6 flex items-start gap-3" role="alert">
            <AlertCircle className="w-5 h-5 text-[var(--arv-error)] shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold text-arv-ink">Growth data unavailable</p>
              <p className="text-sm text-arv-ink-secondary mt-1">{error}</p>
            </div>
          </div>
        ) : !report ? (
          <div className="arv-surface-card p-8 text-sm text-arv-ink-secondary">
            No verified product events have been recorded yet. Retention is not inferred from presence or app opens.
          </div>
        ) : (
          <>
            <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              <StatCard label="Registered accounts" value={formatNumber(totalAccounts)} hint="Firebase accounts" icon={Users} />
              <StatCard label="Analytics-tracked registrations" value={formatNumber(summary.registeredUsers)} hint="Since authoritative events began" icon={UserCheck} />
              <StatCard label="Activated users" value={formatNumber(summary.activatedUsers)} hint={activationRate == null ? 'Activation unavailable' : `${formatPercent(activationRate)} of tracked registrations`} icon={TrendingUp} />
              <StatCard label="Returning users" value={formatNumber(summary.returningUsers)} hint="Activity after their registration day" icon={Activity} />
            </section>

            <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              <StatCard label="DAU" value={formatNumber(summary.dau)} hint="Meaningful activity today" />
              <StatCard label="WAU" value={formatNumber(summary.wau)} hint="Rolling 7 days" />
              <StatCard label="MAU" value={formatNumber(summary.mau)} hint="Rolling 30 days" />
              <StatCard label="DAU / MAU" value={dauMau == null ? 'Unavailable' : `${dauMau.toFixed(1)}%`} hint="Today vs rolling 30 days" />
            </section>

            <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="arv-surface-card p-4">
                <h2 className="font-semibold text-arv-ink">Latest observed retention</h2>
                <p className="text-xs text-arv-ink-secondary mt-1">Cohorts are counted on the exact Lagos calendar day, not “within N days”.</p>
                <div className="mt-4 space-y-2">
                  {[1, 7, 30].map((day) => {
                    const row = latestObserved(day);
                    const value = row?.days?.[day];
                    return (
                      <div key={day} className="flex items-center justify-between text-sm">
                        <span className="text-arv-ink-secondary">D{day}</span>
                        <span className="font-semibold text-arv-ink">
                          {value?.observed
                            ? formatPercent(rate(value.retainedUsers, value.cohortSize))
                            : 'Not yet observed'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="arv-surface-card p-4 lg:col-span-2">
                <h2 className="font-semibold text-arv-ink">Meaningful activity</h2>
                <p className="text-xs text-arv-ink-secondary mt-1">Daily count of verified meaningful events in the selected period.</p>
                {daily.length === 0 ? (
                  <p className="text-sm text-arv-ink-secondary mt-4">No aggregate days in this period.</p>
                ) : (
                  <div className="mt-4 flex items-end gap-1 h-32" role="img" aria-label="Daily meaningful events">
                    {daily.slice(-30).map((row) => {
                      const value = Number(row.meaningfulEvents) || 0;
                      return (
                        <div key={row.date} className="flex-1 min-w-0" title={`${row.date}: ${value}`}>
                          <div
                            className="w-full rounded-t bg-[color-mix(in_srgb,var(--arv-brand-violet)_70%,transparent)]"
                            style={{ height: `${Math.max(2, Math.round((value / maxMeaningful) * 100))}%` }}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>

            <section className="arv-surface-card overflow-hidden">
              <div className="px-4 py-3 border-b border-arv-line flex items-center gap-2">
                <CalendarDays className="w-4 h-4 text-arv-ink-secondary" aria-hidden="true" />
                <h2 className="font-semibold text-arv-ink">Retention cohorts</h2>
              </div>
              {latestCohorts.length === 0 ? (
                <p className="p-6 text-sm text-arv-ink-secondary">No completed cohort windows yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-arv-surface-inset text-left text-xs text-arv-ink-secondary">
                      <tr>
                        <th className="px-4 py-2 font-medium">Cohort</th>
                        <th className="px-4 py-2 font-medium">Size</th>
                        <th className="px-4 py-2 font-medium">D1</th>
                        <th className="px-4 py-2 font-medium">D7</th>
                        <th className="px-4 py-2 font-medium">D30</th>
                      </tr>
                    </thead>
                    <tbody>
                      {latestCohorts.map((cohort) => (
                        <tr key={cohort.cohortDate} className="border-t border-arv-line">
                          <td className="px-4 py-2 text-arv-ink">{formatDateKey(cohort.cohortDate)}</td>
                          <td className="px-4 py-2 text-arv-ink-secondary">{formatNumber(cohort.cohortSize)}</td>
                          {[1, 7, 30].map((day) => {
                            const value = cohort.days?.[day];
                            return (
                              <td key={day} className="px-4 py-2">
                                {value?.observed
                                  ? formatPercent(rate(value.retainedUsers, value.cohortSize))
                                  : <span className="text-xs text-arv-ink-secondary">Incomplete</span>}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="arv-surface-card p-4">
                <h2 className="font-semibold text-arv-ink">Acquisition sources</h2>
                {sources.length === 0 ? (
                  <p className="text-sm text-arv-ink-secondary mt-3">No attributed acquisition source yet.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {sources.map((source) => (
                      <li key={source.source} className="flex items-center justify-between text-sm">
                        <span className="text-arv-ink-secondary capitalize">{source.source || 'unknown'}</span>
                        <span className="text-arv-ink">{formatNumber(source.users)} users · {formatNumber(source.activated)} activated</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="arv-surface-card p-4">
                <h2 className="font-semibold text-arv-ink">Referral conversion</h2>
                <div className="mt-3 grid grid-cols-3 gap-3 text-center">
                  <div>
                    <p className="text-xl font-bold text-arv-ink">{formatNumber(summary.referralsAttributed)}</p>
                    <p className="text-xs text-arv-ink-secondary">Attributed</p>
                  </div>
                  <div>
                    <p className="text-xl font-bold text-arv-ink">{formatNumber(summary.referredActivated)}</p>
                    <p className="text-xs text-arv-ink-secondary">Activated</p>
                  </div>
                  <div>
                    <p className="text-xl font-bold text-arv-ink">{formatNumber(summary.referredRetained)}</p>
                    <p className="text-xs text-arv-ink-secondary">Retained D7+</p>
                  </div>
                </div>
                <p className="mt-3 text-xs text-arv-ink-secondary">
                  Link opens are not tracked; an opened invite is never presented as a successful referral.
                </p>
              </div>
            </section>

            <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <StatCard label="Creators" value={formatNumber(summary.creators)} hint="Users who published a post or Vibe" />
              <StatCard label="Community participants" value={formatNumber(summary.communityParticipants)} hint="Users with a verified community join" />
              <StatCard label="Incomplete cohorts" value={formatNumber(coverage.incompleteCohorts)} hint="Not yet fully observed" />
            </section>
          </>
        )}
      </main>
    </div>
  );
}
