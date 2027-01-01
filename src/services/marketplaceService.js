// src/services/marketplaceService.js
//
// Digital assets, presets, sound packs, creator merchandise, and real Firestore transactions.

import { svcLogger } from './ServiceKit.js';
import { coinsToUsd, MAX_COIN_OPERATION } from '../shared/levelConfig.cjs';
import { getFirestoreInstance } from '../firebase/firebase.js';
import { resolveActorName } from './profileReadModel.js';
import localforage from 'localforage';

const log = svcLogger('marketplaceService');

class MarketplaceService {
  constructor() {
    this.cart = [];
    this.orders = [];
    this._ordersOwner = null;
  }

  _ordersKey(uid) {
    return `arvdoul_marketplace_orders_${uid}`;
  }

  async _ensureOrdersFor(uid) {
    if (!uid || this._ordersOwner === uid) return;
    this._ordersOwner = uid;
    this.orders = [];
    try {
      const saved = await localforage.getItem(this._ordersKey(uid));
      if (Array.isArray(saved) && this._ordersOwner === uid) {
        this.orders = [...saved, ...this.orders];
      }
    } catch (e) {
      log.warn('Local order history read failed', { error: e?.message });
    }
  }

  async _saveOrders(uid = this._ordersOwner) {
    if (!uid) return;
    try {
      await localforage.setItem(this._ordersKey(uid), this.orders);
    } catch (e) {
      log.warn('Local order history write failed', { error: e?.message });
    }
  }

  /**
   * Creators whose marketplace listings must not surface for the viewer:
   * blocked, blocked-by and muted. Delegates to the graph spine (bounded,
   * fails open).
   */
  async _getHiddenAuthors(viewerId) {
    if (!viewerId) return new Set();
    // A safety read failure withholds the marketplace rather than showing hidden authors.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(viewerId);
  }

  async getProductsPage(category = 'All', viewerId = null, options = {}) {
    const { cursorId = null, pageSize = 30, creatorId = null } = options;
    log.info('Fetching marketplace products from Firestore', { category, cursorId, creatorId });
    try {
      const firestore = await getFirestoreInstance();
      const { collection, getDocs, query, where, orderBy, limit, startAfter, doc, getDoc } = await import('firebase/firestore');

      const hiddenAuthors = await this._getHiddenAuthors(viewerId);
      if (creatorId && hiddenAuthors.has(creatorId)) {
        return { items: [], hasMore: false, nextCursor: null };
      }
      const colRef = collection(firestore, 'marketplace_items');

      if (creatorId) {
        const creatorSnap = await getDocs(
          query(colRef, where('creatorId', '==', creatorId), limit(Math.max(pageSize * 2, 60)))
        );
        const creatorItems = [];
        creatorSnap.forEach((docSnap) => {
          const data = docSnap.data();
          if (hiddenAuthors.has(data.creatorId)) return;
          if (data.isDeleted === true || data.status === 'removed') return;
          if (category && category !== 'All' && data.category !== category) return;
          creatorItems.push({ id: docSnap.id, ...data });
        });
        const toMillis = (ts) => {
          if (!ts) return 0;
          if (typeof ts.toMillis === 'function') return ts.toMillis();
          if (typeof ts.seconds === 'number') return ts.seconds * 1000;
          const ms = new Date(ts).getTime();
          return Number.isFinite(ms) ? ms : 0;
        };
        creatorItems.sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        const sliced = creatorItems.slice(0, pageSize);
        return {
          items: sliced,
          hasMore: creatorItems.length > pageSize,
          nextCursor: null,
        };
      }

      let nextCursorId = cursorId || null;
      let items = [];
      let snap = null;
      // A page can be entirely hidden/removed; keep paging (bounded) so the
      // caller does not receive a false "no more products" empty page.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        let q = query(colRef, orderBy('createdAt', 'desc'));

        if (category && category !== 'All') {
          // Keep the same recency order as the unfiltered page. Without the
          // orderBy Firestore returned an arbitrary document order.
          q = query(colRef, where('category', '==', category), orderBy('createdAt', 'desc'));
        }

        if (nextCursorId) {
          const cursorSnap = await getDoc(doc(firestore, 'marketplace_items', nextCursorId));
          if (cursorSnap.exists()) q = query(q, startAfter(cursorSnap));
        }
        q = query(q, limit(pageSize));

        snap = await getDocs(q);
        snap.forEach(docSnap => {
          const data = docSnap.data();
          if (hiddenAuthors.has(data.creatorId)) return;
          if (data.isDeleted === true || data.status === 'removed') return;
          items.push({ id: docSnap.id, ...data });
        });

        if (items.length > 0 || snap.size < pageSize) break;
        nextCursorId = snap.docs[snap.docs.length - 1]?.id || null;
        if (!nextCursorId) break;
      }

      return {
        items,
        hasMore: snap?.size === pageSize,
        nextCursor: snap?.size ? snap.docs[snap.size - 1].id : null,
      };
    } catch (err) {
      // Rethrow: a swallowed read failure rendered an empty-but-successful page
      // ("No products yet") and made the screen's own error state unreachable.
      log.error('Error fetching marketplace products', err);
      throw err;
    }
  }

  async getProducts(category = 'All', viewerId = null, options = {}) {
    const page = await this.getProductsPage(category, viewerId, options);
    return page.items;
  }

  async getProductById(id, viewerId = null) {
    const firestore = await getFirestoreInstance();
    const { doc, getDoc } = await import('firebase/firestore');
    // A read failure must not look like "product not found": the purchase path
    // resolves through this method, and a transient error would otherwise be
    // reported to the buyer as a withdrawn listing.
    const snap = await getDoc(doc(firestore, 'marketplace_items', id)).catch((err) => {
      log.error('Error fetching product by id', err);
      throw err;
    });
    if (!snap.exists()) return null;
    const data = snap.data();
    if (data.isDeleted === true || data.status === 'removed') return null;
    if (viewerId && data.creatorId) {
      const hidden = await this._getHiddenAuthors(viewerId);
      if (hidden.has(data.creatorId)) return null;
    }
    return { id: snap.id, ...data };
  }

  async purchaseProductWithCoins(productId, buyerUser) {
    log.info('Purchasing product with coins', { productId });
    if (!buyerUser?.uid) {
      throw new Error('Sign in to purchase items.');
    }

    // Resolve through the same hidden/deleted gate as the listing so a direct
    // product link cannot bypass a block or buy a withdrawn item.
    const product = await this.getProductById(productId, buyerUser.uid);
    if (!product) {
      throw new Error('Product not found.');
    }

    if (product.stock <= 0) {
      throw new Error('This item is currently out of stock.');
    }

    // server-authoritative purchase: the purchaseMarketplaceItem Cloud
    // Function atomically debits the coins (double-entry ledger), decrements
    // stock and creates the order. Client-side writes to marketplace_items
    // are denied by rules (buyer != creator), so there is no client fallback
    // for this money path — it fails loudly until the function is deployed.
    // The result is NOT fabricated: if the function did not return an order
    // there is no order, and the caller must not be shown a plausible-looking
    // receipt for a purchase that never happened.
    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const { newIdempotencyKey } = await import('../utils/IdempotencyKey.js');
      // Stable key for this purchase intent: a transport-level retry of the
      // same call reuses it, so the server debits once. (A fresh click is a new
      // intent and gets a new key.)
      const idempotencyKey = newIdempotencyKey();
      const result = (await callFunction(FUNCTIONS.PURCHASE_MARKETPLACE_ITEM, { productId, idempotencyKey })) || {};
      if (!result.success || !result.order) {
        throw new Error('Purchase did not complete: the server returned no order.');
      }
      const order = {
        ...result.order,
        // The callable already knows the post-debit total; keep it on the
        // in-memory result so the screen does not have to re-read a cached
        // balance that may still hold the pre-purchase value.
        newBalance: typeof result.newBalance === 'number' ? result.newBalance : null,
      };
      await this._ensureOrdersFor(buyerUser.uid);
      this.orders.unshift(order);
      await this._saveOrders(buyerUser.uid);
      // The callable debits the ledger without going through monetizationService,
      // so its 15 s balance cache still holds the pre-purchase total.
      const { getMonetizationService } = await import('./monetizationService.js');
      getMonetizationService().invalidateBalanceCache(buyerUser.uid);
      return order;
    } catch (err) {
      const msg = err?.message || String(err);
      // Only a genuinely missing deployment gets the deployment message; a
      // paused marketplace, quota error or deadline must surface as itself.
      if (err?.code === 'functions/not-found' || /not deployed|function.*not found/i.test(msg)) {
        throw new Error('Purchase requires the purchaseMarketplaceItem Cloud Function to be deployed.');
      }
      throw err;
    }
  }

  async listNewProduct(productData, creator) {
    // Honest listing: real creator identity only (no fabricated names,
    // handles, avatars or "Verified" badges), zero ratings until real
    // reviews exist, stock explicitly set by the seller.
    if (!creator?.uid) {
      throw new Error('Sign in to list a product');
    }
    const title = typeof productData?.title === 'string' ? productData.title.trim() : '';
    if (!title || title.length > 120) {
      throw new Error('A listing needs a title of 1-120 characters.');
    }
    const description = typeof productData?.description === 'string' ? productData.description : '';
    if (description.length > 2000) {
      throw new Error('A listing description is limited to 2000 characters.');
    }
    const priceCoins = Math.max(0, Math.min(MAX_COIN_OPERATION, Math.trunc(Number(productData.priceCoins) || 0)));
    const stock = Math.max(0, Math.min(100_000, Math.trunc(Number(productData.stock) || 1)));
    const newProd = {
      title,
      category: productData.category || 'Digital Assets',
      // Top-level creatorId is REQUIRED by firestore.rules
      // (match /marketplace_items/{itemId} create: creatorId == uid()).
      creatorId: creator.uid,
      creator: {
        id: creator?.uid || null,
        name: resolveActorName([creator?.displayName, creator?.username], creator?.uid),
        username: creator?.username ? `@${creator.username}` : null,
        avatar: creator?.photoURL || null,
        badge: null
      },
      priceCoins,
      // Derived from `priceCoins`, never accepted from the client: the detail
      // view renders both side by side, so an independent `priceUsd` let a
      // seller advertise "$1" on a 10,000-coin listing.
      priceUsd: Number(coinsToUsd(priceCoins).toFixed(2)),
      // `rating`/`reviewsCount`/`salesCount` are NOT seeded. No writer ever sets
      // a rating or a review count (there is no review pipeline), and the only
      // sales writer (`functions/monetization.js#purchaseMarketplaceItem`)
      // increments `salesCount` on an existing doc. Seeding them to `0` made
      // every listing present an unwritten `0` as a measured rating/review count;
      // `MarketplaceScreen` already renders "No reviews yet" when `rating` is
      // absent, and `salesCount` is shown only when it is a positive number.
      image: productData.image || null,
      description,
      includes: typeof productData.includes === 'string' && productData.includes
        ? productData.includes.split('\n').slice(0, 30)
        : [],
      isDigital: productData.isDigital !== false,
      // Explicit seller stock (default 1 = they are listing one item).
      stock,
    };

    const firestore = await getFirestoreInstance();
    const { collection, addDoc, serverTimestamp } = await import('firebase/firestore');
    const docRef = await addDoc(collection(firestore, 'marketplace_items'), {
      ...newProd,
      // The create rule authorises on `creatorId == uid()`; keep the owner
      // field visible in the write payload itself (not only inside a spread).
      creatorId: creator.uid,
      // Timestamp, not an ISO string: the feed orders by this field and a
      // mixed string/Timestamp column orders unpredictably.
      createdAt: serverTimestamp(),
    });

    return { id: docRef.id, ...newProd, createdAt: new Date() };
  }
}

export const marketplaceService = new MarketplaceService();
export default marketplaceService;

