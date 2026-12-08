// Community channels: the server has owned channel CRUD and channel messaging
// (`getCommunityChannels` / `getChannelMessages` / `sendChannelMessage`) with
// paging, slow mode, announcement permissions and mute-aware fan-out, but no
// screen ever called it — the feature was unreachable from the app.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Hash, Lock, Loader2, Megaphone, Pin, Plus, Send, Trash2, Volume2, VolumeX } from 'lucide-react';
import { toast } from 'sonner';
import { getCommunityService } from '../../services/communityService';
import { useAuth } from '../../context/AuthContext';
import LazyImage from '../Shared/LazyImage';
import { logIgnored } from '../../utils/logIgnored';

const PAGE_SIZE = 40;

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function mergeChannelMessages(previous, incoming) {
  const byId = new Map(previous.map((message) => [message.id, message]));
  incoming.forEach((message) => {
    if (!message?.id) return;
    if (message.isDeleted === true) byId.delete(message.id);
    else byId.set(message.id, message);
  });
  const toMs = (value) => {
    const ms = value?.toMillis?.() ?? (value ? new Date(value).getTime() : 0);
    return Number.isFinite(ms) ? ms : 0;
  };
  return Array.from(byId.values()).sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
}

const CommunityChannels = ({ communityId, canManage = false, initialChannelId = null }) => {
  const { user } = useAuth();
  const communityService = getCommunityService();

  const [channels, setChannels] = useState([]);
  const [activeChannelId, setActiveChannelId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingChannels, setLoadingChannels] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState('');
  const [muteState, setMuteState] = useState({ communityMuted: false, mutedChannels: [] });
  const [newChannelName, setNewChannelName] = useState('');
  const [creatingChannel, setCreatingChannel] = useState(false);

  const activeChannel = channels.find((c) => c.id === activeChannelId) || null;
  const channelMuted = muteState.mutedChannels.includes(activeChannelId);
  const readOnly = activeChannel?.type === 'announcements' && !canManage;

  const loadChannels = useCallback(async () => {
    if (!communityId) return;
    setLoadingChannels(true);
    try {
      const list = await communityService.getCommunityChannels(communityId);
      setChannels(list);
      setActiveChannelId((current) => {
        if (current && list.some((c) => c.id === current)) return current;
        // A notification deep link (`?channel=`) wins over the first channel.
        if (initialChannelId && list.some((c) => c.id === initialChannelId)) return initialChannelId;
        return list[0]?.id || null;
      });
    } catch (err) {
      toast.error(err?.message || 'Could not load channels');
    } finally {
      setLoadingChannels(false);
    }
  }, [communityId, communityService, initialChannelId]);

  const loadMuteState = useCallback(async () => {
    if (!user?.uid || !communityId) return;
    try {
      setMuteState(await communityService.getCommunityMuteState(user.uid, communityId));
    } catch (error) {
      logIgnored('CommunityChannels.loadMuteState')(error);
      setMuteState({ communityMuted: false, mutedChannels: [] });
    }
  }, [user?.uid, communityId, communityService]);

  useEffect(() => {
    loadChannels();
    loadMuteState();
  }, [loadChannels, loadMuteState]);

  const loadSeqRef = useRef(0);
  const loadMessages = useCallback(async (channelId, { beforeId = null } = {}) => {
    if (!communityId || !channelId) return;
    const seq = ++loadSeqRef.current;
    if (beforeId) setLoadingOlder(true);
    else setLoadingMessages(true);
    try {
      const page = await communityService.getChannelMessages(communityId, channelId, {
        limit: PAGE_SIZE,
        beforeId,
      });
      // Switching channels (or re-opening history) must not let a slow older
      // request overwrite the newer channel's page.
      if (seq !== loadSeqRef.current) return;
      setHasMore(page.hasMore);
      setMessages((prev) => (beforeId ? [...page.messages, ...prev] : page.messages));
    } catch (err) {
      if (seq === loadSeqRef.current) toast.error(err?.message || 'Could not load messages');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoadingOlder(false);
        setLoadingMessages(false);
      }
    }
  }, [communityId, communityService]);

  useEffect(() => {
    if (!activeChannelId) {
      setMessages([]);
      setHasMore(false);
      return;
    }
    loadMessages(activeChannelId);
  }, [activeChannelId, loadMessages]);

  useEffect(() => {
    if (!communityId || !activeChannelId) return undefined;
    let cancelled = false;
    let unsubscribe = null;
    communityService
      .subscribeToChannelMessages(communityId, activeChannelId, {
        onChange: (live) => {
          if (cancelled) return;
          setMessages((prev) => mergeChannelMessages(prev, live));
        },
        onError: (error) => logIgnored('CommunityChannels.subscribeToChannelMessages')(error),
      })
      .then((fn) => {
        if (cancelled) fn?.();
        else unsubscribe = fn;
      })
      .catch((error) => logIgnored('CommunityChannels.subscribeToChannelMessages')(error));
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [communityId, activeChannelId, communityService]);

  const handleSend = async () => {
    const content = draft.trim();
    if (!content || !activeChannelId) return;
    setSending(true);
    try {
      const message = await communityService.sendChannelMessage(communityId, activeChannelId, { content });
      if (message) setMessages((prev) => [...prev, message]);
      setDraft('');
    } catch (err) {
      toast.error(err?.message || 'Message was not sent');
    } finally {
      setSending(false);
    }
  };

  const handleToggleChannelMute = async () => {
    if (!user?.uid || !activeChannelId) return;
    const next = !channelMuted;
    try {
      const result = await communityService.toggleMuteChannel(user.uid, communityId, activeChannelId, next);
      setMuteState((prev) => ({ ...prev, mutedChannels: result.mutedChannels }));
      toast.success(next ? 'Channel muted' : 'Channel unmuted');
    } catch (err) {
      toast.error(err?.message || 'Could not update the mute setting');
    }
  };

  const handleModerateMessage = async (message, action) => {
    if (!message?.id || !activeChannelId) return;
    try {
      await communityService.moderateChannelMessage(communityId, activeChannelId, message.id, action);
      if (action === 'delete') {
        setMessages((prev) => prev.filter((item) => item.id !== message.id));
      } else {
        setMessages((prev) => prev.map((item) => (
          item.id === message.id ? { ...item, isPinned: action === 'pin' } : item
        )));
      }
    } catch (err) {
      toast.error(err?.message || 'Could not moderate the message');
    }
  };

  const handleToggleCommunityMute = async () => {
    if (!user?.uid) return;
    const next = !muteState.communityMuted;
    try {
      const result = await communityService.toggleMuteCommunity(user.uid, communityId, next);
      setMuteState((prev) => ({ ...prev, communityMuted: Boolean(result.communityMuted) }));
      toast.success(next ? 'Community muted' : 'Community unmuted');
    } catch (err) {
      toast.error(err?.message || 'Could not update the mute setting');
    }
  };

  const handleCreateChannel = async () => {
    const name = newChannelName.trim();
    if (!name) return;
    setCreatingChannel(true);
    try {
      const channel = await communityService.createCommunityChannel(communityId, { name });
      setNewChannelName('');
      await loadChannels();
      if (channel?.id) setActiveChannelId(channel.id);
      toast.success('Channel created');
    } catch (err) {
      toast.error(err?.message || 'Could not create the channel');
    } finally {
      setCreatingChannel(false);
    }
  };

  const handleDeleteChannel = async (channelId) => {
    try {
      await communityService.deleteCommunityChannel(communityId, channelId);
      setChannels((prev) => prev.filter((c) => c.id !== channelId));
      if (activeChannelId === channelId) setActiveChannelId(null);
      toast.success('Channel deleted');
    } catch (err) {
      toast.error(err?.message || 'Could not delete the channel');
    }
  };

  if (loadingChannels) {
    return (
      <div className="flex items-center justify-center py-12 text-gray-500">
        <Loader2 className="w-5 h-5 animate-spin mr-2" aria-hidden="true" />
        Loading channels…
      </div>
    );
  }

  if (!channels.length) {
    return (
      <div className="bg-white/80 dark:bg-gray-800/70 backdrop-blur-xl rounded-2xl p-6 border border-gray-200/60 dark:border-gray-700/60">
        <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-2">Channels</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {canManage
            ? 'No channels yet. Create the first one for your community.'
            : 'This community has no channels yet.'}
        </p>
        {canManage && (
          <div className="mt-4 flex gap-2">
            <input
              type="text"
              value={newChannelName}
              onChange={(e) => setNewChannelName(e.target.value)}
              maxLength={60}
              aria-label="New channel name"
              placeholder="Channel name"
              className="flex-1 px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
            />
            <button
              type="button"
              onClick={handleCreateChannel}
              disabled={creatingChannel || !newChannelName.trim()}
              className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium disabled:opacity-50"
            >
              {creatingChannel ? 'Creating…' : 'Create'}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-4">
      <aside className="bg-white/80 dark:bg-gray-800/70 backdrop-blur-xl rounded-2xl p-3 border border-gray-200/60 dark:border-gray-700/60">
        <h2 className="px-2 py-1 text-xs font-bold uppercase tracking-wider text-gray-500">Channels</h2>
        <button
          type="button"
          onClick={handleToggleCommunityMute}
          aria-pressed={muteState.communityMuted}
          className={`w-full mb-2 flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs font-medium ${
            muteState.communityMuted
              ? 'text-red-500 bg-red-50 dark:bg-red-900/20'
              : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
          }`}
        >
          {muteState.communityMuted
            ? <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
            : <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />}
          {muteState.communityMuted ? 'Community muted' : 'Mute community'}
        </button>
        <ul className="space-y-1">
          {channels.map((channel) => {
            const isActive = channel.id === activeChannelId;
            return (
              <li key={channel.id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setActiveChannelId(channel.id)}
                  aria-current={isActive ? 'true' : undefined}
                  className={`flex-1 flex items-center gap-2 px-2 py-2 rounded-lg text-sm text-left truncate ${
                    isActive
                      ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-medium'
                      : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                  }`}
                >
                  {channel.type === 'announcements'
                    ? <Megaphone className="w-4 h-4 shrink-0" aria-hidden="true" />
                    : channel.isLocked
                      ? <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                      : <Hash className="w-4 h-4 shrink-0" aria-hidden="true" />}
                  <span className="truncate">{channel.name}</span>
                </button>
                {canManage && channel.id !== 'general' && (
                  <button
                    type="button"
                    onClick={() => handleDeleteChannel(channel.id)}
                    aria-label={`Delete channel ${channel.name}`}
                    className="p-1 text-gray-400 hover:text-red-500"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>

        {canManage && (
          <div className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-700 space-y-2">
            <input
              type="text"
              value={newChannelName}
              onChange={(e) => setNewChannelName(e.target.value)}
              maxLength={60}
              aria-label="New channel name"
              placeholder="New channel"
              className="w-full px-2 py-1.5 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
            />
            <button
              type="button"
              onClick={handleCreateChannel}
              disabled={creatingChannel || !newChannelName.trim()}
              className="w-full flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-indigo-600 text-white text-sm disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              {creatingChannel ? 'Creating…' : 'Add channel'}
            </button>
          </div>
        )}
      </aside>

      <section className="bg-white/80 dark:bg-gray-800/70 backdrop-blur-xl rounded-2xl border border-gray-200/60 dark:border-gray-700/60 flex flex-col min-h-[420px]">
        <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <div className="min-w-0">
            <h3 className="font-semibold text-gray-900 dark:text-white truncate">
              {activeChannel ? activeChannel.name : 'Select a channel'}
            </h3>
            {activeChannel?.description && (
              <p className="text-xs text-gray-500 truncate">{activeChannel.description}</p>
            )}
          </div>
          {activeChannel && (
            <button
              type="button"
              onClick={handleToggleChannelMute}
              aria-label={channelMuted ? 'Unmute channel' : 'Mute channel'}
              className={`p-2 rounded-lg ${channelMuted ? 'text-red-500 bg-red-50 dark:bg-red-900/20' : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700'}`}
            >
              {channelMuted
                ? <VolumeX className="w-4 h-4" aria-hidden="true" />
                : <Volume2 className="w-4 h-4" aria-hidden="true" />}
            </button>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          {hasMore && (
            <button
              type="button"
              onClick={() => loadMessages(activeChannelId, { beforeId: messages[0]?.id })}
              disabled={loadingOlder || !messages[0]?.id}
              className="w-full text-xs text-indigo-600 dark:text-indigo-400 py-1 disabled:opacity-50"
            >
              {loadingOlder ? 'Loading…' : 'Load older messages'}
            </button>
          )}
          {loadingMessages ? (
            <div className="flex items-center justify-center py-8 text-gray-500">
              <Loader2 className="w-4 h-4 animate-spin mr-2" aria-hidden="true" />
              Loading messages…
            </div>
          ) : messages.length === 0 ? (
            <p className="text-sm text-gray-500 text-center py-8">
              No messages in this channel yet.
            </p>
          ) : (
            messages.map((message) => (
              <article key={message.id} className="flex gap-2">
                <div className="w-8 h-8 shrink-0 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden">
                  {message.senderPhoto ? (
                    <LazyImage src={message.senderPhoto} alt="" className="w-full h-full object-cover" />
                  ) : null}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-gray-900 dark:text-white truncate">
                      {message.senderName || 'Member'}
                    </span>
                    <span className="text-[11px] text-gray-400">{formatTime(message.createdAt)}</span>
                    {message.isPinned ? (
                      <Pin className="w-3 h-3 text-purple-500" aria-label="Pinned" />
                    ) : null}
                    {(canManage || message.senderId === user?.uid) ? (
                      <span className="flex items-center gap-1">
                        {canManage ? (
                          <button
                            type="button"
                            onClick={() => handleModerateMessage(message, message.isPinned ? 'unpin' : 'pin')}
                            aria-label={message.isPinned ? 'Unpin message' : 'Pin message'}
                            className="p-1 rounded text-gray-400 hover:text-purple-500"
                          >
                            <Pin className="w-3 h-3" />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => handleModerateMessage(message, 'delete')}
                          aria-label="Delete message"
                          className="p-1 rounded text-gray-400 hover:text-red-500"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </span>
                    ) : null}
                  </div>
                  <p className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap break-words">
                    {message.content}
                  </p>
                </div>
              </article>
            ))
          )}
        </div>

        <footer className="p-3 border-t border-gray-200 dark:border-gray-700">
          {readOnly ? (
            <p className="text-xs text-gray-500">
              Only community leaders and moderators can post in this channel.
            </p>
          ) : (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
                maxLength={4000}
                aria-label={`Message ${activeChannel?.name || 'channel'}`}
                placeholder={activeChannel ? `Message #${activeChannel.name}` : 'Select a channel'}
                disabled={!activeChannelId || sending}
                className="flex-1 px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white disabled:opacity-50"
              />
              <button
                type="button"
                onClick={handleSend}
                disabled={!draft.trim() || sending || !activeChannelId}
                aria-label="Send message"
                className="p-2 rounded-lg bg-indigo-600 text-white disabled:opacity-50"
              >
                {sending
                  ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  : <Send className="w-4 h-4" aria-hidden="true" />}
              </button>
            </div>
          )}
        </footer>
      </section>
    </div>
  );
};

export default CommunityChannels;
