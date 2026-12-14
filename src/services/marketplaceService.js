// src/services/marketplaceService.js
//
// Digital assets, presets, sound packs, creator merchandise, and real Firestore transactions.

import { svcLogger } from './ServiceKit.js';
import { getFirestoreInstance } from '../firebase/firebase.js';
import localforage from 'localforage';

const log = svcLogger('marketplaceService');

class MarketplaceService {
  constructor() {
    this.cart = [];
    this.orders = [];
    this._initOrdersPromise = this._initOrdersStore();
  }

  async _initOrdersStore() {
    try {
      const saved = await localforage.getItem('arvdoul_marketplace_orders');
      if (Array.isArray(saved)) {
        this.orders = saved;
      }
    } catch (e) {
      log.warn('Local order history read failed', { error: e?.message });
    }
  }

  async _saveOrders() {
    try {
      await localforage.setItem('arvdoul_marketplace_orders', this.orders);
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
    const { cursorId = null, pageSize = 30 } = options;
    log.info('Fetching marketplace products from Firestore', { category, cursorId });
    try {
      const firestore = await getFirestoreInstance();
      const { collection, getDocs, query, where, orderBy, limit, startAfter, doc, getDoc } = await import('firebase/firestore');

      const hiddenAuthors = await this._getHiddenAuthors(viewerId);
      const colRef = collection(firestore, 'marketplace_items');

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
      log.error('Error fetching marketplace products', err);
      return { items: [], hasMore: false, nextCursor: null };
    }
  }

  async getProducts(category = 'All', viewerId = null) {
    const page = await this.getProductsPage(category, viewerId);
    return page.items;
  }

  async getProductById(id, viewerId = null) {
    try {
      const firestore = await getFirestoreInstance();
      const { doc, getDoc } = await import('firebase/firestore');
      const snap = await getDoc(doc(firestore, 'marketplace_items', id));
      if (snap.exists()) {
        const data = snap.data();
        if (data.isDeleted === true || data.status === 'removed') return null;
        if (viewerId && data.creatorId) {
          const hidden = await this._getHiddenAuthors(viewerId);
          if (hidden.has(data.creatorId)) return null;
        }
        return { id: snap.id, ...data };
      }
    } catch (err) {
      log.error('Error fetching product by id', err);
    }
    return null;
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
      await this._initOrdersPromise;
      this.orders.unshift(order);
      await this._saveOrders();
      // The callable debits the ledger without going through monetizationService,
      // so its 15 s balance cache still holds the pre-purchase total.
      const { getMonetizationService } = await import('./monetizationService.js');
      getMonetizationService().invalidateBalanceCache(buyerUser.uid);
      return order;
    } catch (err) {
      const msg = err?.message || String(err);
      throw new Error(
        msg.includes('purchaseMarketplaceItem') || msg.includes('INTERNAL') || msg.includes('UNAVAILABLE')
          ? 'Purchase requires the purchaseMarketplaceItem Cloud Function to be deployed.'
          : msg
      );
    }
  }

  async listNewProduct(productData, creator) {
    // Honest listing: real creator identity only (no fabricated names,
    // handles, avatars or "Verified" badges), zero ratings until real
    // reviews exist, stock explicitly set by the seller.
    if (!creator?.uid) {
      throw new Error('Sign in to list a product');
    }
    const newProd = {
      title: productData.title,
      category: productData.category || 'Digital Assets',
      // Top-level creatorId is REQUIRED by firestore.rules
      // (match /marketplace_items/{itemId} create: creatorId == uid()).
      creatorId: creator.uid,
      creator: {
        id: creator?.uid || null,
        name: creator?.displayName || '',
        username: creator?.username ? `@${creator.username}` : null,
        avatar: creator?.photoURL || null,
        badge: null
      },
      priceCoins: Math.max(0, Number(productData.priceCoins) || 0),
      priceUsd: productData.priceUsd != null ? Number(productData.priceUsd) : null,
      // `rating`/`reviewsCount`/`salesCount` are NOT seeded. No writer ever sets
      // a rating or a review count (there is no review pipeline), and the only
      // sales writer (`functions/monetization.js#purchaseMarketplaceItem`)
      // increments `salesCount` on an existing doc. Seeding them to `0` made
      // every listing present an unwritten `0` as a measured rating/review count;
      // `MarketplaceScreen` already renders "No reviews yet" when `rating` is
      // absent, and `salesCount` is shown only when it is a positive number.
      image: productData.image || null,
      description: productData.description || '',
      includes: productData.includes ? productData.includes.split('\n') : [],
      isDigital: productData.isDigital !== false,
      // Explicit seller stock (default 1 = they are listing one item).
      stock: Math.max(0, Number(productData.stock) || 1),
      createdAt: new Date().toISOString()
    };

    const firestore = await getFirestoreInstance();
    const { collection, addDoc } = await import('firebase/firestore');
    const docRef = await addDoc(collection(firestore, 'marketplace_items'), newProd);

    return { id: docRef.id, ...newProd };
  }
}

export const marketplaceService = new MarketplaceService();
export default marketplaceService;

