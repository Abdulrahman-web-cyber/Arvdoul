import { useState } from 'react';
import { Database, Loader2 } from 'lucide-react';
import { callFunction, FUNCTIONS } from '../../services/callableService.js';
import { logger } from '../../utils/Logger.js';

/**
 * Folds legacy supergroup message shards (`messages_YYYY_MM`) into the canonical
 * `conversations/{id}/messages` collection (N634). The server callable is
 * admin-only, id-preserving, idempotent and bounded to one page per call, so
 * this walks it page by page with a hard cap instead of issuing one unbounded
 * request.
 */
const MAX_PAGES_PER_SHARD = 200;

export default function MessageShardRepair() {
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState(null);

  const run = async () => {
    setRunning(true);
    setError(null);
    setSummary(null);
    const totals = { conversations: 0, shards: 0, scanned: 0, copied: 0, alreadyPresent: 0 };
    try {
      const discovery = await callFunction(FUNCTIONS.MIGRATE_MESSAGE_SHARDS, {});
      for (const conversationId of discovery?.conversationIds || []) {
        totals.conversations += 1;
        const listed = await callFunction(FUNCTIONS.MIGRATE_MESSAGE_SHARDS, { conversationId });
        for (const shardId of listed?.shardIds || []) {
          totals.shards += 1;
          let afterId = null;
          for (let page = 0; page < MAX_PAGES_PER_SHARD; page += 1) {
            const res = await callFunction(FUNCTIONS.MIGRATE_MESSAGE_SHARDS, {
              conversationId,
              shardId,
              afterId,
            });
            totals.scanned += res?.scanned || 0;
            totals.copied += res?.copied || 0;
            totals.alreadyPresent += res?.alreadyPresent || 0;
            afterId = res?.nextAfterId || null;
            if (!afterId) break;
          }
        }
      }
      setSummary(totals);
    } catch (err) {
      logger.error('Message shard repair failed', err);
      setError(err?.message || 'Repair failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="p-6 rounded-2xl bg-white dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-arv-line shadow-sm space-y-4">
      <h2 className="text-base font-semibold flex items-center gap-2">
        <Database className="w-4 h-4 text-[var(--arv-brand-violet)]" />
        Legacy message shards
      </h2>
      <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
        Supergroup messages were once written to monthly shard collections that could not be
        indexed. This copies them into the canonical message collection. It is idempotent, so it
        is safe to run again.
      </p>
      <button
        type="button"
        onClick={run}
        disabled={running}
        className="px-4 py-2 rounded-xl bg-[var(--arv-brand-violet)] text-onmedia text-sm font-medium disabled:opacity-60 flex items-center gap-2"
      >
        {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4" />}
        {running ? 'Repairing…' : 'Repair legacy shards'}
      </button>
      {error && <p className="text-sm text-[var(--arv-error)]">{error}</p>}
      {summary && (
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-arv-ink-secondary">Conversations</dt><dd>{summary.conversations}</dd>
          <dt className="text-arv-ink-secondary">Shards</dt><dd>{summary.shards}</dd>
          <dt className="text-arv-ink-secondary">Scanned</dt><dd>{summary.scanned}</dd>
          <dt className="text-arv-ink-secondary">Copied</dt><dd>{summary.copied}</dd>
          <dt className="text-arv-ink-secondary">Already present</dt><dd>{summary.alreadyPresent}</dd>
        </dl>
      )}
    </div>
  );
}
