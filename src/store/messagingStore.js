// src/store/messagingStore.js

import { logger as __log } from '../utils/Logger.js';
import { create } from 'zustand';
import { produce } from 'immer';
import {
  saveScopedDraft,
  loadScopedDraft,
  clearScopedDraft,
  MESSAGE_DELIVERY_STATES,
} from '../config/messagingContracts.js';

let _messagingServicePromise = null;
async function loadMessagingService() {
  if (!_messagingServicePromise) {
    _messagingServicePromise = import('../services/messagesService').then((m) => m.default || m);
  }
  return _messagingServicePromise;
}

export const useMessagingStore = create((set, get) => ({
  conversations: [],
  conversationsLoading: false,
  conversationsHasMore: true,
  conversationsNextCursor: null,
  conversationsError: null,
  unreadCounts: {},
  totalUnreadCount: 0,

  messages: {}, // { [conversationId]: Message[] }
  messagesLoading: {}, // { [conversationId]: boolean }
  messagesHasMore: {}, // { [conversationId]: boolean }
  messagesNextCursor: {}, // { [conversationId]: any }
  messagesError: {}, // { [conversationId]: Error | null }

  selectedConversationId: null,
  drafts: {}, // { [conversationId]: string }
  callHistory: [],
  callHistoryLoading: false,

  activeSubscriptions: {}, // { [conversationId]: unsubscribe }
  subscriptionStates: {}, // { [conversationId]: { state, error } }

  conversationsRequestSeq: 0,
  messagesRequestSeq: {},

  loadConversations: async (userId, options = {}) => {
    const state = get();
    if (state.conversationsLoading && !options.force) return;

    const reqSeq = (state.conversationsRequestSeq || 0) + 1;
    set({
      conversationsLoading: true,
      conversationsError: null,
      conversationsRequestSeq: reqSeq,
    });

    try {
      // Only continue from a cursor when the caller explicitly asks for the next
      // page. A plain reload (e.g. after creating a conversation) must refetch
      // page 1; otherwise the store's stale cursor was sent and the list
      // silently appended an old page instead of refreshing.
      const messagingService = await loadMessagingService();
      const result = await messagingService.getUserConversations(userId, {
        limit: options.limit || 20,
        startAfter: options.startAfter || null,
        cacheFirst: options.cacheFirst !== undefined ? options.cacheFirst : !options.force,
      });

      if (get().conversationsRequestSeq !== reqSeq) return;

      if (result.success) {
        set(
          produce((draft) => {
            if (options.startAfter) {
              draft.conversations = [...draft.conversations, ...result.conversations];
            } else {
              draft.conversations = result.conversations;
            }
            draft.conversationsHasMore = result.hasMore || false;
            draft.conversationsNextCursor = result.nextCursor || null;
            // Sync per-conversation unread map from the real sharded unreadCount
            const nextUnread = options.startAfter ? { ...draft.unreadCounts } : {};
            for (const c of (result.conversations || [])) {
              if (c?.id && !c.isAd) {
                nextUnread[c.id] = Number(c.unreadCount) || 0;
              }
            }
            draft.unreadCounts = nextUnread;
            draft.totalUnreadCount = Object.values(nextUnread).reduce((a, b) => a + b, 0);
          })
        );
      }
    } catch (error) {
      if (get().conversationsRequestSeq !== reqSeq) return;
      set({ conversationsError: error });
      __log.error('Failed to load conversations:', error);
    } finally {
      if (get().conversationsRequestSeq === reqSeq) {
        set({ conversationsLoading: false });
      }
    }
  },

  loadMessages: async (conversationId, options = {}) => {
    const state = get();
    const isLoadMore = Boolean(options.loadMore || options.startAfter);
    if (state.messagesLoading[conversationId] && !options.force) return;

    const cursor = isLoadMore
      ? (options.startAfter || state.messagesNextCursor[conversationId] || null)
      : null;
    const reqSeq = (state.messagesRequestSeq[conversationId] || 0) + 1;

    set(
      produce((draft) => {
        draft.messagesLoading[conversationId] = true;
        draft.messagesError[conversationId] = null;
        draft.messagesRequestSeq[conversationId] = reqSeq;
      })
    );

    try {
      const messagingService = await loadMessagingService();
      const result = await messagingService.getMessages(conversationId, {
        limit: options.limit || 30,
        startAfter: cursor,
        deferReactions: options.deferReactions !== false,
        onReactionsLoaded: (reactionsMap) => {
          if (!reactionsMap || typeof reactionsMap.get !== 'function' || reactionsMap.size === 0) return;
          set(
            produce((draft) => {
              const list = draft.messages[conversationId];
              if (!Array.isArray(list)) return;
              list.forEach((m) => {
                const r = reactionsMap.get(m.id);
                if (r) m.reactions = r;
              });
            })
          );
        },
      });

      if (get().messagesRequestSeq[conversationId] !== reqSeq) return;

      if (result.success) {
        set(
          produce((draft) => {
            if (isLoadMore && cursor) {
              // Append older messages (pagination) while deduplicating ids
              const existing = draft.messages[conversationId] || [];
              const existingIds = new Set(existing.map((m) => m.id));
              const older = (result.messages || []).filter((m) => m?.id && !existingIds.has(m.id));
              draft.messages[conversationId] = [...older, ...existing];
            } else {
              // Replace messages (initial load or explicit refresh)
              draft.messages[conversationId] = result.messages || [];
            }
            draft.messagesHasMore[conversationId] = result.hasMore || false;
            // getMessages returns chronological (oldest-first) order, so the
            // oldest message in the page is the FIRST element.
            const oldest = (draft.messages[conversationId] || result.messages)?.[0];
            const oldestAt = oldest?.createdAt?.toDate?.() || oldest?.createdAt;
            draft.messagesNextCursor[conversationId] = oldestAt
              ? new Date(oldestAt).toISOString()
              : null;
          })
        );

        // Mark as read if requested (only when userId is known)
        const readerId = options.userId || messagingService.getService?.()?.auth?.currentUser?.uid;
        if (options.markAsRead !== false && readerId) {
          get().markConversationAsRead(conversationId, readerId);
        }
      }
    } catch (error) {
      if (get().messagesRequestSeq[conversationId] !== reqSeq) return;
      set(
        produce((draft) => {
          draft.messagesError[conversationId] = error;
        })
      );
      __log.error('Failed to load messages:', error);
    } finally {
      if (get().messagesRequestSeq[conversationId] === reqSeq) {
        set(
          produce((draft) => {
            draft.messagesLoading[conversationId] = false;
          })
        );
      }
    }
  },

  sendMessage: async (conversationId, messageData, userId, displayName, photoURL, options = {}) => {

    // Generate optimistic message
    const optimisticId = `temp_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
    const optimisticMessage = {
      id: optimisticId,
      conversationId,
      senderId: userId,
      // Optimistic identity only when real; the reader resolves the real
      // participant rather than showing a fabricated 'Unknown' sender.
      senderName: displayName || null,
      senderPhoto: photoURL || null,
      type: messageData.type || 'text',
      content: messageData.content || '',
      media: messageData.media || null,
      replyTo: messageData.replyTo || null,
      forwardFrom: messageData.forwardFrom || null,
      mentions: messageData.mentions || [],
      reactions: {},
      isEdited: false,
      isDeleted: false,
      deletedFor: [],
      readBy: [],
      deliveredTo: [],
      createdAt: new Date(),
      updatedAt: new Date(),
      encrypted: false,
      _optimistic: true,
      _pending: true,
      deliveryState: MESSAGE_DELIVERY_STATES.SENDING,
    };

    // Optimistic update
    set(
      produce((draft) => {
        if (!draft.messages[conversationId]) {
          draft.messages[conversationId] = [];
        }
        draft.messages[conversationId].push(optimisticMessage);

        // Update conversation last message
        const convIndex = draft.conversations.findIndex((c) => c.id === conversationId);
        if (convIndex !== -1) {
          draft.conversations[convIndex].lastMessage = optimisticMessage;
          draft.conversations[convIndex].updatedAt = new Date();
          // Move to top
          const conv = draft.conversations.splice(convIndex, 1)[0];
          draft.conversations.unshift(conv);
        }
      })
    );

    try {
      const messagingService = await loadMessagingService();
      const result = await messagingService.sendMessage(conversationId, messageData, {
        ...options,
        idempotencyKey: options.idempotencyKey || optimisticId,
      });

      if (result.success) {
        const isQueued = Boolean(result.offlineQueued);
        const nextDeliveryState = isQueued
          ? MESSAGE_DELIVERY_STATES.QUEUED
          : (result.deliveryState || MESSAGE_DELIVERY_STATES.PERSISTED);
        // Replace optimistic message with real message
        set(
          produce((draft) => {
            const msgIndex = draft.messages[conversationId].findIndex((m) => m.id === optimisticId);
            if (msgIndex !== -1) {
              draft.messages[conversationId][msgIndex] = {
                ...(result.message || draft.messages[conversationId][msgIndex]),
                id: result.messageId || result.message?.id || optimisticId,
                _optimistic: false,
                _pending: false,
                _queued: isQueued,
                _persisted: !isQueued,
                deliveryState: nextDeliveryState,
              };
            }
          })
        );
        return result;
      } else {
        throw new Error('Send failed');
      }
    } catch (error) {
      // Mark as failed
      set(
        produce((draft) => {
          const msgIndex = draft.messages[conversationId].findIndex((m) => m.id === optimisticId);
          if (msgIndex !== -1) {
            draft.messages[conversationId][msgIndex]._pending = false;
            draft.messages[conversationId][msgIndex]._failed = true;
            draft.messages[conversationId][msgIndex]._error = error.message;
          }
        })
      );
      __log.error('Send message error:', error);
      throw error;
    }
  },

  addMessage: (conversationId, message) => {
    const state = get();
    const exists = state.messages[conversationId]?.some((m) => m.id === message.id);
    if (exists) return;

    set(
      produce((draft) => {
        if (!draft.messages[conversationId]) {
          draft.messages[conversationId] = [];
        }
        draft.messages[conversationId].push(message);

        // Update conversation
        const convIndex = draft.conversations.findIndex((c) => c.id === conversationId);
        if (convIndex !== -1) {
          draft.conversations[convIndex].lastMessage = message;
          draft.conversations[convIndex].updatedAt = message.createdAt;
          const conv = draft.conversations.splice(convIndex, 1)[0];
          draft.conversations.unshift(conv);
        }
      })
    );
  },

  applyRealtimeEvent: (conversationId, event, activeUserId = null) => {
    if (!conversationId || !event) return;
    set(
      produce((draft) => {
        if (event.type === 'new_message' && event.message) {
          if (!draft.messages[conversationId]) draft.messages[conversationId] = [];
          const idx = draft.messages[conversationId].findIndex((m) => m.id === event.message.id);
          if (idx === -1) {
            draft.messages[conversationId].push(event.message);
          } else {
            draft.messages[conversationId][idx] = {
              ...draft.messages[conversationId][idx],
              ...event.message,
              _pending: false,
              _optimistic: false,
            };
          }
          const conv = draft.conversations.find((c) => c.id === conversationId);
          if (conv) {
            conv.lastMessage = event.message;
            conv.updatedAt = event.message.createdAt || new Date();
          }
        } else if (event.type === 'message_updated' && event.message) {
          const list = draft.messages[conversationId] || [];
          if (activeUserId && Array.isArray(event.message.deletedFor) && event.message.deletedFor.includes(activeUserId)) {
            draft.messages[conversationId] = list.filter((m) => m.id !== event.message.id);
          } else {
            const idx = list.findIndex((m) => m.id === event.message.id);
            if (idx !== -1) {
              list[idx] = { ...list[idx], ...event.message };
            }
          }
        } else if (event.type === 'message_removed' && event.messageId) {
          const list = draft.messages[conversationId] || [];
          draft.messages[conversationId] = list.filter((m) => m.id !== event.messageId);
        } else if (event.type === 'conversation_updated' && event.conversation) {
          const idx = draft.conversations.findIndex((c) => c.id === conversationId);
          if (idx !== -1) {
            draft.conversations[idx] = {
              ...draft.conversations[idx],
              ...event.conversation,
            };
          }
        } else if (event.type === 'subscription_state') {
          draft.subscriptionStates[conversationId] = {
            state: event.state || 'live',
            error: event.error || null,
          };
        } else if (event.type === 'subscription_error') {
          draft.subscriptionStates[conversationId] = {
            state: 'error',
            error: event.message || event.error || 'Connection interrupted',
          };
        }
      })
    );
  },

  retryFailedMessage: async (conversationId, failedMessageId, options = {}) => {
    const list = get().messages[conversationId] || [];
    const target = list.find((m) => m.id === failedMessageId);
    if (!target) return { success: false };

    set(
      produce((draft) => {
        const idx = (draft.messages[conversationId] || []).findIndex((m) => m.id === failedMessageId);
        if (idx !== -1) {
          draft.messages[conversationId][idx]._failed = false;
          draft.messages[conversationId][idx]._pending = true;
          draft.messages[conversationId][idx]._error = null;
        }
      })
    );

    const payload = target._retryPayload || {
      type: target.type || 'text',
      content: target.content || '',
      replyTo: target.replyTo || null,
      linkPreview: target.linkPreview || null,
      sharedContent: target.sharedContent || null,
    };

    try {
      const messagingService = await loadMessagingService();
      const result = await messagingService.sendMessage(conversationId, payload, {
        ...options,
        idempotencyKey: target._retryIdempotencyKey || failedMessageId,
      });
      if (result?.success) {
        set(
          produce((draft) => {
            const idx = (draft.messages[conversationId] || []).findIndex((m) => m.id === failedMessageId);
            if (idx !== -1) {
              draft.messages[conversationId][idx] = {
                ...(result.message || draft.messages[conversationId][idx]),
                id: result.messageId || failedMessageId,
                _optimistic: false,
                _pending: false,
                _failed: false,
                _queued: Boolean(result.offlineQueued),
                _persisted: !result.offlineQueued,
                deliveryState: result.offlineQueued
                  ? MESSAGE_DELIVERY_STATES.QUEUED
                  : (result.deliveryState || MESSAGE_DELIVERY_STATES.PERSISTED),
              };
            }
          })
        );
      }
      return result;
    } catch (error) {
      set(
        produce((draft) => {
          const idx = (draft.messages[conversationId] || []).findIndex((m) => m.id === failedMessageId);
          if (idx !== -1) {
            draft.messages[conversationId][idx]._pending = false;
            draft.messages[conversationId][idx]._failed = true;
            draft.messages[conversationId][idx]._error = error?.message || 'Retry failed';
          }
        })
      );
      throw error;
    }
  },

  removeFailedMessage: (conversationId, failedMessageId) => {
    set(
      produce((draft) => {
        if (!draft.messages[conversationId]) return;
        draft.messages[conversationId] = draft.messages[conversationId].filter((m) => m.id !== failedMessageId);
      })
    );
  },

  reactToMessage: async (conversationId, messageId, userId, reaction) => {
    let previousReactions = null;
    set(
      produce((draft) => {
        const messages = draft.messages[conversationId] || [];
        const msgIndex = messages.findIndex((m) => m.id === messageId);
        if (msgIndex !== -1) {
          const msg = messages[msgIndex];
          previousReactions = msg.reactions ? { ...msg.reactions } : {};
          if (!msg.reactions) msg.reactions = {};
          if (msg.reactions[userId] === reaction) {
            delete msg.reactions[userId];
          } else {
            msg.reactions[userId] = reaction;
          }
        }
      })
    );

    try {
      const messagingService = await loadMessagingService();
      await messagingService.reactToMessage(conversationId, messageId, userId, reaction);
    } catch (error) {
      if (previousReactions !== null) {
        set(
          produce((draft) => {
            const messages = draft.messages[conversationId] || [];
            const msgIndex = messages.findIndex((m) => m.id === messageId);
            if (msgIndex !== -1) {
              messages[msgIndex].reactions = previousReactions;
            }
          })
        );
      }
      __log.error('Reaction error:', error);
      throw error;
    }
  },

  deleteMessage: async (conversationId, messageId, userId, forEveryone = false) => {
    set(
      produce((draft) => {
        const messages = draft.messages[conversationId] || [];
        const msgIndex = messages.findIndex((m) => m.id === messageId);
        if (msgIndex !== -1) {
          if (forEveryone) {
            messages[msgIndex].isDeleted = true;
            messages[msgIndex].content = '[Message deleted]';
          } else {
            messages[msgIndex].deletedFor.push(userId);
          }
        }
      })
    );

    try {
      const messagingService = await loadMessagingService();
      await messagingService.deleteMessage(messageId, conversationId, userId, forEveryone);
    } catch (error) {
      await get().loadMessages(conversationId);
      __log.error('Delete message error:', error);
      throw error;
    }
  },

  editMessage: async (conversationId, messageId, userId, newContent) => {
    set(
      produce((draft) => {
        const messages = draft.messages[conversationId] || [];
        const msgIndex = messages.findIndex((m) => m.id === messageId);
        if (msgIndex !== -1) {
          messages[msgIndex].content = newContent;
          messages[msgIndex].isEdited = true;
          messages[msgIndex].updatedAt = new Date();
        }
      })
    );

    try {
      const messagingService = await loadMessagingService();
      await messagingService.editMessage(messageId, conversationId, userId, newContent);
    } catch (error) {
      await get().loadMessages(conversationId);
      __log.error('Edit message error:', error);
      throw error;
    }
  },

  markConversationAsRead: async (conversationId, userId) => {
    const messagingService = await loadMessagingService();
    const resolvedUid = userId || messagingService.getService?.()?.auth?.currentUser?.uid;
    if (!resolvedUid) return;
    set(
      produce((draft) => {
        draft.unreadCounts[conversationId] = 0;
        draft.totalUnreadCount = Object.values(draft.unreadCounts).reduce((a, b) => a + b, 0);
        const conv = draft.conversations.find((c) => c.id === conversationId);
        if (conv) conv.unreadCount = 0;
      })
    );
    try {
      await messagingService.markConversationAsRead(conversationId, resolvedUid);
    } catch (error) {
      __log.error('Mark read error:', error);
    }
  },

  togglePinConversation: async (conversationId, userId, currentlyPinned) => {
    if (!conversationId || !userId) return;
    const messagingService = await loadMessagingService();
    if (currentlyPinned) await messagingService.unpinConversation(conversationId, userId);
    else await messagingService.pinConversation(conversationId, userId);
    set(
      produce((draft) => {
        const conv = draft.conversations.find((c) => c.id === conversationId);
        if (conv) {
          const list = new Set(conv.pinnedBy || []);
          if (currentlyPinned) list.delete(userId);
          else list.add(userId);
          conv.pinnedBy = Array.from(list);
        }
      })
    );
  },

  toggleMuteConversation: async (conversationId, userId, currentlyMuted) => {
    if (!conversationId || !userId) return;
    const messagingService = await loadMessagingService();
    if (currentlyMuted) await messagingService.unmuteConversation(conversationId, userId);
    else await messagingService.muteConversation(conversationId, userId);
    set(
      produce((draft) => {
        const conv = draft.conversations.find((c) => c.id === conversationId);
        if (conv) {
          const list = new Set(conv.mutedBy || []);
          if (currentlyMuted) list.delete(userId);
          else list.add(userId);
          conv.mutedBy = Array.from(list);
        }
      })
    );
  },

  toggleArchiveConversation: async (conversationId, userId, currentlyArchived) => {
    if (!conversationId || !userId) return;
    const messagingService = await loadMessagingService();
    if (currentlyArchived) await messagingService.unarchiveConversation(conversationId, userId);
    else await messagingService.archiveConversation(conversationId, userId);
    set(
      produce((draft) => {
        const conv = draft.conversations.find((c) => c.id === conversationId);
        if (conv) {
          const list = new Set(conv.archivedBy || []);
          if (currentlyArchived) list.delete(userId);
          else list.add(userId);
          conv.archivedBy = Array.from(list);
        }
      })
    );
  },

  saveDraft: (conversationId, content, userId = null) => {
    if (userId) saveScopedDraft(userId, conversationId, content);
    set(
      produce((draft) => {
        if (!content || (typeof content === 'string' && !content.trim())) {
          delete draft.drafts[conversationId];
        } else {
          draft.drafts[conversationId] = typeof content === 'string' ? content : (content.text || '');
        }
      })
    );
  },

  getDraft: (conversationId, userId = null) => {
    const inMem = get().drafts[conversationId];
    if (inMem) return inMem;
    if (userId) {
      const scoped = loadScopedDraft(userId, conversationId);
      return scoped?.text || '';
    }
    return '';
  },

  clearDraft: (conversationId, userId = null) => {
    if (userId) clearScopedDraft(userId, conversationId);
    set(
      produce((draft) => {
        delete draft.drafts[conversationId];
      })
    );
  },

  selectConversation: (conversationId) => {
    set({ selectedConversationId: conversationId });
  },

  deselectConversation: () => {
    set({ selectedConversationId: null });
  },

  clearConversation: (conversationId) => {
    set(
      produce((draft) => {
        delete draft.messages[conversationId];
        delete draft.messagesLoading[conversationId];
        delete draft.messagesHasMore[conversationId];
        delete draft.messagesNextCursor[conversationId];
        delete draft.messagesError[conversationId];
        delete draft.drafts[conversationId];
      })
    );
  },

  deleteConversation: async (conversationId, userId) => {
    const messagingService = await loadMessagingService();
    const resolvedUid = userId || messagingService.getService?.()?.auth?.currentUser?.uid;
    if (!conversationId || !resolvedUid) return { success: false };
    const result = await messagingService.deleteConversation(conversationId, resolvedUid);
    set(
      produce((draft) => {
        draft.conversations = (draft.conversations || []).filter((c) => c.id !== conversationId);
        delete draft.unreadCounts[conversationId];
        draft.totalUnreadCount = Object.values(draft.unreadCounts).reduce((a, b) => a + b, 0);
        if (draft.selectedConversationId === conversationId) {
          draft.selectedConversationId = null;
        }
        delete draft.messages[conversationId];
        delete draft.messagesLoading[conversationId];
        delete draft.messagesHasMore[conversationId];
        delete draft.messagesNextCursor[conversationId];
        delete draft.messagesError[conversationId];
        delete draft.drafts[conversationId];
      })
    );
    return result;
  },

  clearAllSubscriptions: () => {
    const state = get();
    Object.values(state.activeSubscriptions).forEach((unsub) => {
      if (typeof unsub === 'function') unsub();
    });
    set({
      activeSubscriptions: {},
    });
  },

  sendMessageGift: async ({ conversationId, recipientId, giftType, note = '' }) => {
    const messagingService = await loadMessagingService();
    const result = await messagingService.sendMessageGift({
      conversationId,
      recipientId,
      giftType,
      note,
    });
    if (result?.message) {
      get().applyRealtimeEvent(conversationId, {
        type: 'new_message',
        message: result.message,
      });
    }
    return result;
  },

  loadCallHistory: async (limitCount = 25) => {
    set({ callHistoryLoading: true });
    try {
      const { getCallService } = await import('../services/callService.js');
      const res = await getCallService().getCallHistory(limitCount);
      set({ callHistory: Array.isArray(res?.calls) ? res.calls : [], callHistoryLoading: false });
      return res;
    } catch (err) {
      set({ callHistoryLoading: false });
      throw err;
    }
  },

  reset: () => {
    get().clearAllSubscriptions();
    set({
      conversations: [],
      conversationsLoading: false,
      conversationsHasMore: true,
      conversationsNextCursor: null,
      conversationsError: null,
      messages: {},
      messagesLoading: {},
      messagesHasMore: {},
      messagesNextCursor: {},
      messagesError: {},
      unreadCounts: {},
      totalUnreadCount: 0,
      selectedConversationId: null,
      drafts: {},
      callHistory: [],
      callHistoryLoading: false,
      activeSubscriptions: {},
    });
  },
}));

export default useMessagingStore;
