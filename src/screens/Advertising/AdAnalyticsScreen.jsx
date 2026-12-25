// src/screens/Advertising/AdAnalyticsScreen.jsx
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Download } from 'lucide-react';
import { toast } from 'sonner';
import advertisingService from '../../services/advertisingService.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { INPUT_CLASS, SURFACE_GLASS_CLASS } from '../CreatePost/createPostConstants.js';
import LoadingSpinner from '../../components/Shared/LoadingSpinner.jsx';
import { formatMoneyMinor, formatCountUnknown } from '../../lib/displayValue.js';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const fmtMoney = (cents, currency = 'USD') => formatMoneyMinor(cents, currency);

export default function AdAnalyticsScreen() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialCampaignId = searchParams.get('campaignId') || '';
  const [campaigns, setCampaigns] = useState([]);
  const [selectedId, setSelectedId] = useState(initialCampaignId);
  const [analytics, setAnalytics] = useState(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  useEffect(() => {
    let active = true;
    raceWithTimeout(
      advertisingService.listAdCampaigns(50),
      10000,
      { timeoutError: 'Loading campaigns timed out.' }
    )
      .then((res) => {
        if (!active) return;
        const list = Array.isArray(res?.campaigns) ? res.campaigns : [];
        setCampaigns(list);
        if (!initialCampaignId && list.length > 0) {
          setSelectedId((prev) => prev || list[0].id);
        }
      })
      .catch((err) => {
        if (active) toast.error(err?.message || 'Failed to load campaigns.');
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial campaign list loads once on mount
  }, []);

  const loadAnalytics = useCallback(async (id) => {
    if (!id) return;
    setLoadingMetrics(true);
    try {
      const res = await raceWithTimeout(
        advertisingService.getAdCampaignAnalytics(id),
        10000,
        { timeoutError: 'Loading campaign analytics timed out.' }
      );
      setAnalytics(res || null);
    } catch (err) {
      toast.error(err?.message || 'Unable to load campaign analytics.');
      setAnalytics(null);
    } finally {
      setLoadingMetrics(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) {
      loadAnalytics(selectedId);
    }
  }, [selectedId, loadAnalytics]);

  const handleSelectChange = (val) => {
    setSelectedId(val);
    setSearchParams(val ? { campaignId: val } : {});
  };

  const handleRecordTestConversion = async () => {
    if (!selectedId) return;
    try {
      await advertisingService.trackAdConversion({
        campaignId: selectedId,
        eventType: 'conversion',
        valueCents: 0,
      });
      toast.success('Attribution event recorded.');
      await loadAnalytics(selectedId);
    } catch (err) {
      toast.error(err?.message || 'Failed to record conversion.');
    }
  };

  const summary = analytics?.summary || {};
  const daily = Array.isArray(analytics?.daily) ? analytics.daily : [];
  const currency = analytics?.campaign?.currency || 'USD';

  const handleExportCsv = () => {
    if (daily.length === 0) return;
    const header = ['Date', 'Impressions', 'Clicks', 'Conversions', 'SpendCents', 'Currency'].join(',');
    const rows = daily.map((row) =>
      [
        `"${row.dateKey || ''}"`,
        Number(row.impressions || 0),
        Number(row.clicks || 0),
        Number(row.conversions || 0),
        Number(row.spendCents || 0),
        `"${currency}"`,
      ].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `arvdoul-ad-analytics-${selectedId || 'campaign'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-[100dvh] bg-arv-canvas dark:bg-arv-canvas text-arv-ink dark:text-onmedia px-4 sm:px-6 lg:px-8 py-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label="Back to Advertising Center"
              onClick={() => navigate('/ads')}
              className="min-h-[44px] min-w-[44px] rounded-xl border border-arv-line dark:border-white/15 flex items-center justify-center hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                Paid Campaign Analytics
              </h1>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                Server-authoritative paid impressions, reach, CTR, CPM, CPC, and conversions
              </p>
            </div>
          </div>

          {selectedId && (
            <div className="flex flex-wrap items-center gap-2">
              {daily.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-arv-line dark:border-white/15 text-xs font-semibold hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Export CSV</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleRecordTestConversion}
                className="min-h-[44px] px-4 py-2 rounded-xl text-onmedia text-xs font-semibold"
                style={{ background: BRAND_GRADIENT }}
              >
                Verify Conversion Pixel
              </button>
            </div>
          )}
        </div>

        <div className={`${SURFACE_GLASS_CLASS} p-4`}>
          <label htmlFor="analytics-campaign-select" className="block text-xs font-medium mb-1.5">
            Select Campaign
          </label>
          {loadingList ? (
            <p className="text-xs text-arv-ink-muted">Loading campaigns...</p>
          ) : campaigns.length === 0 ? (
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              No campaigns available. Create a campaign first.
            </p>
          ) : (
            <select
              id="analytics-campaign-select"
              value={selectedId}
              onChange={(e) => handleSelectChange(e.target.value)}
              className={INPUT_CLASS}
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} ({c.status})
                </option>
              ))}
            </select>
          )}
        </div>

        {loadingMetrics ? (
          <div className={`${SURFACE_GLASS_CLASS} p-12 flex justify-center`}>
            <LoadingSpinner size="md" />
          </div>
        ) : analytics ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
              {[
                { label: 'Paid Impressions', value: formatCountUnknown(summary.impressions) },
                { label: 'Unique Paid Reach', value: formatCountUnknown(summary.reach) },
                { label: 'Clicks', value: formatCountUnknown(summary.clicks) },
                { label: 'CTR', value: summary.ctr == null ? '—' : `${Number(summary.ctr).toFixed(2)}%` },
                { label: 'Total Spend', value: fmtMoney(summary.spendCents, currency) },
                { label: 'CPM', value: fmtMoney(summary.cpmCents, currency) },
                { label: 'CPC', value: fmtMoney(summary.cpcCents, currency) },
                { label: 'Conversions', value: formatCountUnknown(summary.conversions) },
              ].map((stat) => (
                <div key={stat.label} className={`${SURFACE_GLASS_CLASS} p-4`}>
                  <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary block">
                    {stat.label}
                  </span>
                  <span className="text-lg font-bold mt-1 block">{stat.value}</span>
                </div>
              ))}
            </div>

            <div className={`${SURFACE_GLASS_CLASS} p-5 space-y-3`}>
              <h2 className="text-sm font-semibold">Daily Delivery Breakdown</h2>
              {daily.length === 0 ? (
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                  No daily paid delivery events recorded yet for this campaign.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="border-b border-arv-line dark:border-white/10 text-arv-ink-secondary dark:text-arv-ink-secondary">
                      <tr>
                        <th className="py-2 pr-4 font-medium">Date</th>
                        <th className="py-2 pr-4 font-medium text-right">Impressions</th>
                        <th className="py-2 pr-4 font-medium text-right">Clicks</th>
                        <th className="py-2 pr-4 font-medium text-right">Conversions</th>
                        <th className="py-2 font-medium text-right">Spend</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:divide-white/5 tabular-nums">
                      {daily.map((row) => (
                        <tr key={row.id || row.dateKey}>
                          <td className="py-2.5 pr-4 font-medium">{row.dateKey}</td>
                          <td className="py-2.5 pr-4 text-right">{formatCountUnknown(row.impressions)}</td>
                          <td className="py-2.5 pr-4 text-right">{formatCountUnknown(row.clicks)}</td>
                          <td className="py-2.5 pr-4 text-right">{formatCountUnknown(row.conversions)}</td>
                          <td className="py-2.5 text-right font-semibold">{fmtMoney(row.spendCents, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
