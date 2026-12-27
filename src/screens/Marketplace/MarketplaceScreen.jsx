// src/screens/Marketplace/MarketplaceScreen.jsx
//
// Digital presets, sample packs, creator merchandise, 1-click coin checkout, and digital delivery

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { ShoppingBag, Coins, Star, Download, Check, Plus, X, Sparkles } from "lucide-react";
import { toast } from 'sonner';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useAppStore } from '../../store/appStore';
import marketplaceService from '../../services/marketplaceService';
import { unknownNumber } from '../../lib/unknownNumber';
import { pickDisplayName } from '../../services/profileReadModel.js';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import { LazyImage } from '../../components/Shared/LazyImage';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial';
import { useFeatureFlag } from '../../hooks/useFeatureFlag';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { sanitizeExternalUrl } from '../../config/messagingContracts.js';
import { readWarmMarketplace, writeWarmMarketplace, removeWarmMarketplace } from '../../utils/localContentCache.js';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const CATEGORIES = ['All', 'Digital Assets', 'Audio & Sounds', 'Merch & Apparel', 'Mentorship & VIP'];

export default function MarketplaceScreen() {
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { user } = useAuth();
  const { currentUser, setAppState } = useAppStore();
  const { blurEnabled } = useAdaptiveMaterial();
  const marketplaceEnabled = useFeatureFlag('monetization.marketplace');
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));

  const [selectedCategory, setSelectedCategory] = useState('All');
  const [warmProducts] = useState(() => readWarmMarketplace(user?.uid, 'All'));
  const [products, setProducts] = useState(() => warmProducts || []);
  const [loading, setLoading] = useState(() => !warmProducts);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [purchasedOrder, setPurchasedOrder] = useState(null);

  // List product modal
  const [isListModalOpen, setIsListModalOpen] = useState(false);
  useEscapeClose(isListModalOpen, () => setIsListModalOpen(false));
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState('Digital Assets');
  const [newPriceCoins, setNewPriceCoins] = useState(1200);
  const [newDescription, setNewDescription] = useState('');

  const loadProducts = useCallback(async ({ hasWarm = false } = {}) => {
    setLoading(!hasWarm);
    try {
      const page = await raceWithTimeout(
        marketplaceService.getProductsPage(selectedCategory, user?.uid),
        10000
      );
      setProducts(page.items);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
      writeWarmMarketplace(user?.uid, selectedCategory, page.items);
    } catch {
      toast.error(hasWarm ? 'Showing cached products; refresh failed.' : 'Failed to load marketplace');
    } finally {
      setLoading(false);
    }
  }, [selectedCategory, user?.uid]);

  const loadMoreProducts = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await marketplaceService.getProductsPage(selectedCategory, user?.uid, { cursorId: nextCursor });
      setProducts((prev) => {
        const merged = new Map(prev.map((product) => [product.id, product]));
        for (const product of page.items) merged.set(product.id, product);
        return Array.from(merged.values());
      });
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
    } catch {
      toast.error('Failed to load more products');
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, selectedCategory, user?.uid]);

  useEffect(() => {
    const cached = readWarmMarketplace(user?.uid, selectedCategory);
    if (Array.isArray(cached) && cached.length > 0) {
      setProducts(cached);
      setLoading(false);
      loadProducts({ hasWarm: true });
      return;
    }
    loadProducts();
  }, [loadProducts, selectedCategory, user?.uid]);

  const [buyingId, setBuyingId] = useState(null);

  const handleBuyWithCoins = async (product) => {
    if (!marketplaceEnabled) {
      toast.error('Marketplace coin checkouts are temporarily paused for maintenance.');
      return;
    }
    if (buyingId) return;
    setBuyingId(product.id);
    try {
      // Real server-side debit (spendCoins CF) — the service checks the real
      // balance and deducts coins on the ledger. No client-supplied balance,
      // no fabricated defaults.
      const order = await marketplaceService.purchaseProductWithCoins(product.id, user);
      setPurchasedOrder(order);
      setProducts((prev) => prev.map((item) => (
        item.id === product.id
          ? {
              ...item,
              stock: Math.max(0, Number(item.stock ?? 1) - 1),
              salesCount: Number(item.salesCount || 0) + 1,
            }
          : item
      )));
      setSelectedProduct((prev) => (
        prev?.id === product.id
          ? { ...prev, stock: Math.max(0, Number(prev.stock ?? 1) - 1) }
          : prev
      ));
      removeWarmMarketplace(user?.uid, selectedCategory);
      // Prefer the server's post-debit total; fall back to a forced read only
      // when an older callable did not return one.
      try {
        const bal = typeof order.newBalance === 'number'
          ? order.newBalance
          : await (await import('../../services/monetizationService.js'))
            .getMonetizationService().getBalance(user?.uid, { forceRefresh: true });
        if (currentUser && typeof bal === 'number') {
          setAppState({ currentUser: { ...currentUser, coins: bal } });
        }
      } catch (e) {
        // The purchase succeeded; only the displayed balance is stale.
        __log.warn('[Marketplace] post-purchase balance refresh failed', e);
      }
      toast.success(`Purchased "${order.productTitle || product.title}" with ${order.amountPaidCoins ?? product.priceCoins} Coins! 🎁`);
    } catch (err) {
      toast.error(err.message || 'Purchase failed');
    } finally {
      setBuyingId(null);
    }
  };

  const handleListProduct = async (e) => {
    e.preventDefault();
    if (!newTitle.trim()) return;

    try {
      const created = await marketplaceService.listNewProduct(
        {
          title: newTitle,
          category: newCategory,
          priceCoins: newPriceCoins,
          description: newDescription
        },
        user
      );
      const nextProducts = [created, ...products];
      setProducts(nextProducts);
      writeWarmMarketplace(user?.uid, selectedCategory, nextProducts);
      setIsListModalOpen(false);
      setNewTitle('');
      setNewDescription('');
      toast.success('Your product is now listed on Arvdoul Marketplace! 🛍️');
    } catch {
      toast.error('Failed to list product');
    }
  };

  return (
    <div className="min-h-[100dvh] pb-32 pt-2 max-w-6xl mx-auto px-3 sm:px-6">
      {/* Header Banner */}
      <div style={{ background: BRAND_GRADIENT }}
      className={`relative overflow-hidden rounded-3xl p-6 sm:p-8 border border-white/20 shadow-2xl mb-8 ${blurEnabled ? 'backdrop-blur' : ''}`}>
        <div className="relative z-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Sparkles className="w-4 h-4 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]" />
              <span className="text-xs font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] uppercase tracking-wider">Arvdoul Creator Commerce</span>
            </div>
            <h1 className="text-2xl sm:text-4xl font-extrabold text-onmedia tracking-tight flex items-center gap-3">
              Creator Marketplace <ShoppingBag className="w-7 h-7 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]" />
            </h1>
            <p className="text-arv-ink-muted text-xs sm:text-sm mt-1 max-w-xl">
              Buy & sell digital LUTs, preset packs, sample libraries, creator merchandise, and 1-on-1 VIP mentorship — creators retain 80% of net coin value (20% platform service fee).
            </p>
          </div>

          <button type="button"
            onClick={() => setIsListModalOpen(true)}
            className="flex items-center gap-2 px-5 py-3 rounded-2xl bg-white/95 text-onaccent font-bold text-sm shadow-xl hover:bg-white hover:scale-105 transition-all whitespace-nowrap"
          >
            <Plus className="w-4 h-4" /> Sell a Product
          </button>
        </div>
      </div>

      {/* Kill switch notice when marketplace checkout is paused */}
      {!marketplaceEnabled && (
        <div className="mb-6 rounded-2xl border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] px-4 py-3 text-xs font-medium text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
          Marketplace coin purchases are temporarily paused while financial controls are reviewed.
        </div>
      )}

      {/* Categories Filter */}
      <div className="flex items-center gap-2 overflow-x-auto pb-3 mb-6 scrollbar-none">
        {CATEGORIES.map((cat) => (
          <button type="button"
            key={cat}
            onClick={() => setSelectedCategory(cat)}
            className={`px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all ${
              selectedCategory === cat
                ? 'bg-arvdoul-gradient text-onmedia shadow-md shadow-arvdoul-purple/30'
                : isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_80%,transparent)] text-arv-ink-muted hover:text-onmedia' : 'bg-white text-arv-ink shadow-sm'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Products Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className={`rounded-3xl border overflow-hidden p-4 space-y-3 animate-pulse ${
                isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark)_40%,transparent)] border-[color-mix(in_srgb,var(--arv-border-strong)_60%,transparent)]' : 'bg-white/60 border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)]'
              }`}
            >
              <div className="h-44 rounded-2xl bg-arv-surface-secondary dark:bg-white/10" />
              <div className="w-3/4 h-4 rounded-lg bg-arv-surface-secondary dark:bg-white/10" />
              <div className="w-1/2 h-3 rounded-lg bg-arv-surface-secondary dark:bg-white/5" />
              <div className="flex justify-between items-center pt-2">
                <div className="w-16 h-5 rounded-lg bg-arv-surface-secondary dark:bg-white/10" />
                <div className="w-20 h-8 rounded-full bg-arv-surface-secondary dark:bg-white/10" />
              </div>
            </div>
          ))}
        </div>
      ) : products.length === 0 ? (
        <div className={`rounded-3xl border p-10 sm:p-14 text-center space-y-3 ${
          isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark)_60%,transparent)] border-arv-line-strong' : 'bg-white border-arv-line shadow-sm'
        }`}>
          <ShoppingBag className="w-10 h-10 mx-auto text-arvdoul-purple/70" aria-hidden="true" />
          <h2 className="text-base font-bold text-arv-ink dark:text-onmedia">
            {selectedCategory === 'All' ? 'No products listed yet' : `No ${selectedCategory.toLowerCase()} yet`}
          </h2>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary max-w-sm mx-auto">
            {selectedCategory === 'All'
              ? 'Be the first creator to list a digital asset, service, or piece of merchandise.'
              : 'Try another category, or list the first product in this one.'}
          </p>
          <button
            type="button"
            onClick={() => setIsListModalOpen(true)}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-arvdoul-gradient text-onmedia hover:opacity-95 text-xs font-bold inline-flex items-center gap-2"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Sell a Product
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          {products.map((prod) => (
            <div
              key={prod.id}
              className={`rounded-3xl border overflow-hidden flex flex-col justify-between transition-all duration-300 hover:-translate-y-1.5 hover:shadow-2xl ${
                isDark ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark)_80%,transparent)] border-arv-line-strong hover:border-arvdoul-purple/50' : 'bg-white border-arv-line'
              }`}
            >
              <div>
                <button type="button" aria-label={`View ${prod.title || 'product'}`} className="relative h-48 w-full overflow-hidden group cursor-pointer text-left" onClick={() => setSelectedProduct(prod)}>
                  {prod.image ? (
                    <LazyImage src={prod.image} alt="" className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />
                  ) : (
                    <div className="w-full h-full bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-brand-violet)_60%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_60%,transparent)] flex items-center justify-center">
                      <ShoppingBag className="w-10 h-10 text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]" />
                    </div>
                  )}
                  <div className="absolute top-3 left-3 px-2.5 py-1 bg-black/70 backdrop-blur rounded-full text-[10px] font-bold text-onmedia uppercase">
                    {prod.category}
                  </div>
                  {prod.creator?.badge && (
                    <div className="absolute top-3 right-3 px-2.5 py-1 bg-arvdoul-gradient rounded-full text-[10px] font-extrabold text-onmedia">
                      {prod.creator.badge}
                    </div>
                  )}
                </button>

                <div className="p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    {prod.creator?.avatar ? (
                      <LazyImage src={prod.creator.avatar} alt="" className="w-5 h-5 rounded-full object-cover" />
                    ) : (
                      <div className="w-5 h-5 rounded-full bg-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)] flex items-center justify-center text-[10px] font-bold text-onmedia shrink-0">
                        {(prod.creator?.name || '?').charAt(0).toUpperCase()}
                      </div>
                    )}
                    <span className="text-xs text-arv-ink-muted font-medium truncate">{pickDisplayName([prod.creator?.name, prod.creator?.displayName, prod.creator?.username], { fallback: '—' })}</span>
                  </div>

                  <h3
                    onClick={() => setSelectedProduct(prod)}
                    className="font-bold text-sm text-onmedia line-clamp-2 cursor-pointer hover:text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] transition-colors"
                  >
                    {prod.title}
                  </h3>

                  <div className="flex items-center justify-between pt-1">
                    {typeof prod.rating === 'number' && prod.rating > 0 ? (
                      <div className="flex items-center gap-1 text-[var(--arv-warning)] text-xs font-bold">
                        <Star className="w-3.5 h-3.5 fill-[var(--arv-warning)]" /> {prod.rating}{unknownNumber(prod.reviewsCount) != null ? ` (${unknownNumber(prod.reviewsCount)})` : ''}
                      </div>
                    ) : (
                      <span className="text-[11px] text-arv-ink-muted">No reviews yet</span>
                    )}
                    {typeof prod.salesCount === 'number' && prod.salesCount > 0 && (
                      <span className="text-[11px] text-arv-ink-muted">{prod.salesCount} sold</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Bottom Price & Buy */}
              <div className="p-5 pt-0 border-t border-[color-mix(in_srgb,var(--arv-border-strong)_60%,transparent)] mt-3 flex items-center justify-between gap-2">
                <div>
                  <span className="text-xs text-arv-ink-muted block">Price</span>
                  <div className="flex items-center gap-1 font-extrabold text-sm text-[var(--arv-warning)]">
                    <Coins className="w-4 h-4" /> {(prod.priceCoins ?? 0).toLocaleString()}
                  </div>
                </div>

                <button type="button"
                  onClick={() => handleBuyWithCoins(prod)}
                  disabled={!marketplaceEnabled || buyingId !== null || Number(prod.stock ?? 1) <= 0}
                  className="px-4 py-2.5 bg-arvdoul-gradient text-onmedia rounded-xl text-xs font-bold shadow-lg shadow-arvdoul-purple/20 flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {!marketplaceEnabled
                    ? 'Paused'
                    : Number(prod.stock ?? 1) <= 0
                      ? 'Sold out'
                      : buyingId === prod.id
                        ? 'Processing…'
                        : 'Buy with Coins'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {!loading && hasMore && (
        <div className="flex justify-center mt-8">
          <button
            type="button"
            onClick={loadMoreProducts}
            disabled={loadingMore}
            className="px-5 py-2.5 rounded-xl border border-arvdoul-purple/40 text-arvdoul-purple dark:text-arvdoul-purple text-sm font-semibold disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            {loadingMore ? 'Loading…' : 'Load more products'}
          </button>
        </div>
      )}

      {/* ==================== PRODUCT DETAILS MODAL ==================== */}
      <AnimatePresence>
        {selectedProduct && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className={`w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 sm:p-8 rounded-3xl border ${
                isDark ? 'bg-[var(--arv-bg-dark)] border-arv-line-strong' : 'bg-white'
              } shadow-2xl space-y-6`}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-center gap-3">
                  {selectedProduct.creator?.avatar ? (
                    <LazyImage src={selectedProduct.creator.avatar} alt="" className="w-10 h-10 rounded-full object-cover" />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)] flex items-center justify-center font-bold text-onmedia shrink-0">
                      {(selectedProduct.creator?.name || '?').charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div>
                    <h3 className="font-bold text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] uppercase">{selectedProduct.category}</h3>
                    <span className="text-sm font-semibold text-onmedia">{pickDisplayName([selectedProduct.creator?.name, selectedProduct.creator?.displayName, selectedProduct.creator?.username], { fallback: '—' })}</span>
                  </div>
                </div>
                <button type="button" onClick={() => setSelectedProduct(null)} className="text-arv-ink-muted hover:text-onmedia p-1">
                  <X className="w-6 h-6" />
                </button>
              </div>

              <div className="relative h-64 rounded-2xl overflow-hidden">
                {selectedProduct.image ? (
                  <LazyImage src={selectedProduct.image} alt="" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-brand-violet)_60%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_60%,transparent)] flex items-center justify-center">
                    <ShoppingBag className="w-12 h-12 text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]" />
                  </div>
                )}
              </div>

              <div>
                <h2 className="text-xl sm:text-2xl font-bold text-onmedia mb-2">{selectedProduct.title}</h2>
                <p className="text-sm text-arv-ink-muted leading-relaxed font-sans">{selectedProduct.description}</p>
              </div>

              {selectedProduct.includes && (
                <div className="p-4 rounded-2xl bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_50%,transparent)] border border-[color-mix(in_srgb,var(--arv-border-strong)_60%,transparent)] space-y-2">
                  <span className="text-xs font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] uppercase tracking-wider block">What's Included:</span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {selectedProduct.includes.map((inc, idx) => (
                      <div key={idx} className="flex items-center gap-2 text-xs text-arv-ink-muted">
                        <Check className="w-4 h-4 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] shrink-0" /> {inc}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between pt-4 border-t border-arv-line-strong">
                <div className="flex items-center gap-2">
                  <Coins className="w-6 h-6 text-[var(--arv-warning)]" />
                  <span className="text-2xl font-extrabold text-[var(--arv-warning)]">{(selectedProduct.priceCoins ?? 0).toLocaleString()} Coins</span>
                  {selectedProduct.priceUsd != null && (
                    <span className="text-xs text-arv-ink-muted">
                      ({typeof selectedProduct.priceUsd === 'number'
                        ? `$${selectedProduct.priceUsd.toFixed(2)}`
                        : `$${selectedProduct.priceUsd}`})
                    </span>
                  )}
                </div>

                <button type="button"
                  onClick={() => {
                    handleBuyWithCoins(selectedProduct);
                    setSelectedProduct(null);
                  }}
                  disabled={!marketplaceEnabled || buyingId !== null}
                  className="px-6 py-3 bg-arvdoul-gradient text-onmedia rounded-2xl text-sm font-bold shadow-xl shadow-arvdoul-purple/30 hover:scale-105 transition-transform flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {!marketplaceEnabled ? 'Purchases Paused' : 'Confirm & Buy Now'}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ==================== PURCHASE SUCCESS RECEIPT MODAL ==================== */}
      <AnimatePresence>
        {purchasedOrder && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur"
          >
            <motion.div
              initial={{ scale: 0.9 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.9 }}
              className={`w-full max-w-md p-6 sm:p-8 rounded-3xl border border-arvdoul-purple/40 ${
                isDark ? 'bg-[var(--arv-bg-dark)]' : 'bg-white'
              } shadow-2xl text-center space-y-5`}
            >
              <div className="w-16 h-16 rounded-full bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)] flex items-center justify-center mx-auto ring-4 ring-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]">
                <Check className="w-8 h-8" />
              </div>

              <div>
                <span className="text-xs font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] uppercase tracking-widest block mb-1">Order Confirmed</span>
                <h3 className="text-xl font-extrabold text-onmedia">{purchasedOrder.product.title}</h3>
                <p className="text-xs text-arv-ink-muted mt-1">Receipt ID: {purchasedOrder.orderId}</p>
              </div>

              <div className="p-4 rounded-2xl bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_60%,transparent)] border border-arv-line-strong text-left space-y-1.5 text-xs text-arv-ink-muted">
                <div className="flex justify-between">
                  <span>Paid With:</span>
                  <span className="font-bold text-[var(--arv-warning)]">{purchasedOrder.amountPaidCoins} Arvdoul Coins</span>
                </div>
                <div className="flex justify-between">
                  <span>Status:</span>
                  <span className="font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">{purchasedOrder.status}</span>
                </div>
              </div>

              {(() => {
                const safeDownloadUrl = sanitizeExternalUrl(purchasedOrder.downloadUrl);
                return safeDownloadUrl ? (
                  <a
                    href={safeDownloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-4 rounded-2xl font-bold bg-arvdoul-gradient text-onmedia shadow-xl shadow-arvdoul-purple/30 flex items-center justify-center gap-2 hover:opacity-95"
                  >
                    <Download className="w-5 h-5" /> Download Digital Asset Pack (.zip)
                  </a>
                ) : (
                  <div className="p-3 bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] rounded-xl text-xs font-medium text-[var(--arv-brand-violet)]">
                    Purchase complete — the seller will provide delivery or access for this item.
                  </div>
                );
              })()}

              <button type="button"
                onClick={() => setPurchasedOrder(null)}
                className="w-full py-3 bg-[var(--arv-bg-dark-elevated)] hover:bg-[var(--arv-bg-dark-glass)] text-arv-ink-muted rounded-xl text-xs font-semibold"
              >
                Close Receipt
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ==================== LIST PRODUCT MODAL ==================== */}
      <AnimatePresence>
        {isListModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              className={`w-full max-w-md p-6 rounded-3xl border ${isDark ? 'bg-[var(--arv-bg-dark)] border-arv-line-strong' : 'bg-white'} shadow-2xl space-y-4`}
            >
              <div className="flex items-center justify-between pb-3 border-b border-arv-line-strong">
                <h3 className="text-lg font-bold text-onmedia flex items-center gap-2">
                  <ShoppingBag className="w-5 h-5 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]" /> List Product on Marketplace
                </h3>
                <button type="button" onClick={() => setIsListModalOpen(false)} className="text-arv-ink-muted hover:text-onmedia">
                  ✕
                </button>
              </div>

              <form onSubmit={handleListProduct} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider mb-2">Product Title</label>
                  <input aria-label="Product Title"
                    type="text"
                    required
                    placeholder="e.g. Master LUTs & Sound Kit 2026"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    className={`w-full p-3.5 rounded-xl text-sm border focus:ring-2 focus:ring-arvdoul-purple outline-none ${
                      isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated'
                    }`}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider mb-2">Category</label>
                    <select aria-label="Category"
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value)}
                      className={`w-full p-3 rounded-xl text-xs border ${isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated'}`}
                    >
                      {CATEGORIES.filter((c) => c !== 'All').map((cat) => (
                        <option key={cat}>{cat}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider mb-2">Price (Coins)</label>
                    <input aria-label="Price (Coins)"
                      type="number"
                      required
                      value={newPriceCoins}
                      onChange={(e) => setNewPriceCoins(e.target.value)}
                      className={`w-full p-3 rounded-xl text-xs border ${isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated'}`}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-arv-ink-muted uppercase tracking-wider mb-2">Description</label>
                  <textarea aria-label="Description"
                    rows={3}
                    placeholder="Describe what the buyer gets..."
                    value={newDescription}
                    onChange={(e) => setNewDescription(e.target.value)}
                    className={`w-full p-3.5 rounded-xl text-sm border focus:ring-2 focus:ring-arvdoul-purple outline-none ${
                      isDark ? 'bg-[var(--arv-bg-dark-elevated)] border-arv-line-strong text-onmedia' : 'bg-arv-canvas-elevated'
                    }`}
                  />
                </div>

                <button
                  type="submit"
                  className="w-full py-4 rounded-2xl font-bold bg-arvdoul-gradient text-onmedia shadow-xl shadow-arvdoul-purple/25 hover:opacity-95"
                >
                  🚀 Publish to Marketplace
                </button>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
