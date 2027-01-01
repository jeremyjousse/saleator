<script lang="ts">
  import { onMount } from 'svelte';
  import {
    AlertTriangle,
    ArrowLeftRight,
    CheckCircle2,
    Copy,
    Download,
    ExternalLink,
    Link2,
    Link2Off,
    RefreshCw,
    Scale,
    Search,
    Tag,
    Trash2,
    Upload,
    X,
  } from 'lucide-svelte';
  import BentoCard from './BentoCard.svelte';
  import type { ListingStatus, NormalizedListing, Platform } from '../types/listing';
  import {
    buildComparisonReport,
    extractPlatformItemId,
    formatCompetitorRefTag,
    matchesComparisonSearch,
    type CatalogEntry,
    type ComparisonPair,
    type ManualLink,
  } from '../services/cross-ref';
  import {
    CATALOG_ENTRIES_KEY,
    MANUAL_LINKS_KEY,
    REF_TAG_ENABLED_KEY,
    clearCatalog,
    exportCatalogJson,
    getCatalogEntries,
    getManualLinks,
    getRefTagEnabled,
    importCatalogJson,
    removeCatalogEntries,
    removeManualLink,
    saveManualLink,
    setRefTagEnabled,
  } from '../services/catalog-storage';
  import { sendMessageToActiveTab } from '../services/messaging';

  type FilterMode =
    | 'all'
    | 'sold_conflict'
    | 'availability_diff'
    | 'price_diff'
    | 'vinted_only'
    | 'leboncoin_only'
    | 'synced';

  interface Props {
    currentListing: NormalizedListing | null;
    oncrosspost: (listing: NormalizedListing, target: Platform) => void;
  }

  let { currentListing, oncrosspost }: Props = $props();

  let entries = $state<CatalogEntry[]>([]);
  let manualLinks = $state<ManualLink[]>([]);
  let refTagEnabled = $state(true);
  let activeFilter = $state<FilterMode>('all');
  let searchQuery = $state('');
  let isScanning = $state(false);
  let feedbackMessage = $state<string | null>(null);
  let errorMessage = $state<string | null>(null);
  let selectedLinkTargetId = $state('');
  let fileInputEl = $state<HTMLInputElement | null>(null);

  const report = $derived(buildComparisonReport(entries, manualLinks));

  const filteredPairs = $derived.by(() => {
    const byState =
      activeFilter === 'all'
        ? report.pairs
        : report.pairs.filter((pair) => pair.state === activeFilter);
    if (!searchQuery.trim()) return byState;
    return byState.filter((pair) => matchesComparisonSearch(pair, searchQuery));
  });

  const activeItemId = $derived.by(() => {
    if (!currentListing) return null;
    return (
      currentListing.platformItemId ??
      extractPlatformItemId(currentListing.originalUrl, currentListing.source)
    );
  });

  const activePair = $derived.by<ComparisonPair | null>(() => {
    if (!currentListing || !activeItemId) return null;
    return (
      report.pairs.find((pair) =>
        currentListing.source === 'vinted'
          ? pair.vinted?.platformItemId === activeItemId
          : pair.leboncoin?.platformItemId === activeItemId,
      ) ?? null
    );
  });

  const activeEntryKey = $derived.by(() => {
    if (!currentListing || !activeItemId) return null;
    const key = `${currentListing.source}:${activeItemId}`;
    return entries.some((entry) => entry.key === key) ? key : null;
  });

  const linkCandidates = $derived.by(() => {
    if (!currentListing) return [];
    const opposite: Platform = currentListing.source === 'vinted' ? 'leboncoin' : 'vinted';
    return entries.filter((entry) => entry.platform === opposite);
  });

  const vintedCount = $derived(entries.filter((e) => e.platform === 'vinted').length);
  const leboncoinCount = $derived(entries.filter((e) => e.platform === 'leboncoin').length);

  async function loadCatalogState(): Promise<void> {
    const [loadedEntries, loadedLinks, loadedRefTag] = await Promise.all([
      getCatalogEntries(),
      getManualLinks(),
      getRefTagEnabled(),
    ]);
    entries = loadedEntries;
    manualLinks = loadedLinks;
    refTagEnabled = loadedRefTag;
  }

  onMount(() => {
    void loadCatalogState();

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local') return;
      if (
        CATALOG_ENTRIES_KEY in changes ||
        MANUAL_LINKS_KEY in changes ||
        REF_TAG_ENABLED_KEY in changes
      ) {
        void loadCatalogState();
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(handleStorageChange);
    }

    return () => {
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
    };
  });

  function showFeedback(msg: string): void {
    feedbackMessage = msg;
    errorMessage = null;
    setTimeout(() => {
      if (feedbackMessage === msg) feedbackMessage = null;
    }, 3500);
  }

  async function handleScanActiveTab(): Promise<void> {
    isScanning = true;
    errorMessage = null;
    try {
      const response = await sendMessageToActiveTab<{
        success: boolean;
        count?: number;
        platform?: Platform;
        error?: string;
      }>({ type: 'SCAN_CATALOG_LIST' });

      if (response?.success) {
        await loadCatalogState();
        const count = response.count ?? 0;
        showFeedback(
          count > 0
            ? `${count} annonce${count > 1 ? 's' : ''} mise${count > 1 ? 's' : ''} en cache !`
            : 'Aucune annonce détectée sur cet onglet.',
        );
      } else {
        errorMessage =
          response?.error ||
          "Ouvrez une annonce, une page d'édition, votre dressing Vinted ou Mes annonces LeBonCoin.";
      }
    } catch (err) {
      errorMessage = `Erreur scan : ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      isScanning = false;
    }
  }

  async function handleToggleRefTag(): Promise<void> {
    const next = !refTagEnabled;
    refTagEnabled = next;
    await setRefTagEnabled(next);
    showFeedback(next ? 'Tag [REF:...] activé pour les dépôts.' : 'Tag [REF:...] désactivé.');
  }

  async function handleCopyRefTag(platform: Platform, id: string): Promise<void> {
    const tag = formatCompetitorRefTag(platform, id);
    try {
      await navigator.clipboard.writeText(tag);
      showFeedback(`Tag ${tag} copié ! Collez-le dans la description concurrente.`);
    } catch {
      errorMessage = `Impossible de copier automatiquement. Tag à copier : ${tag}`;
    }
  }

  async function handleInsertRefOnActiveTab(
    competitorPlatform: Platform,
    competitorId: string,
  ): Promise<void> {
    errorMessage = null;
    try {
      const response = await sendMessageToActiveTab<{
        success: boolean;
        message?: string;
      }>({
        type: 'INSERT_COMPETITOR_REF',
        competitorPlatform,
        competitorId,
        expectedPlatform: currentListing?.source,
        expectedItemId: activeItemId ?? undefined,
      });

      if (response?.success) {
        await loadCatalogState();
        showFeedback(response.message || 'Référence inter-site ajoutée dans la description !');
      } else {
        errorMessage =
          response?.message ||
          "Ouvrez la page d'édition (/editer ou /edit) de l'annonce pour insérer la référence.";
      }
    } catch (err) {
      errorMessage = `Erreur insertion : ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async function handleLinkActiveWithSelected(): Promise<void> {
    if (!currentListing || !activeItemId || !selectedLinkTargetId) return;
    const vintedId = currentListing.source === 'vinted' ? activeItemId : selectedLinkTargetId;
    const leboncoinId = currentListing.source === 'leboncoin' ? activeItemId : selectedLinkTargetId;
    manualLinks = await saveManualLink(vintedId, leboncoinId);
    selectedLinkTargetId = '';
    showFeedback('Annonces liées dans le comparateur.');
  }

  async function handleConfirmSuggestion(pair: ComparisonPair): Promise<void> {
    if (!pair.vinted || !pair.leboncoin) return;
    manualLinks = await saveManualLink(pair.vinted.platformItemId, pair.leboncoin.platformItemId);
    showFeedback('Correspondance confirmée.');
  }

  async function handleUnlink(pair: ComparisonPair): Promise<void> {
    if (!pair.vinted || !pair.leboncoin) return;
    manualLinks = await removeManualLink(pair.vinted.platformItemId, pair.leboncoin.platformItemId);
    showFeedback('Lien supprimé.');
  }

  function pairEntryKeys(pair: ComparisonPair): string[] {
    return [pair.vinted?.key, pair.leboncoin?.key].filter((k): k is string => Boolean(k));
  }

  async function handleRemoveFromStock(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await removeCatalogEntries(keys);
    await loadCatalogState();
    showFeedback(
      keys.length > 1 ? 'Annonces supprimées des stocks.' : 'Annonce supprimée des stocks.',
    );
  }

  async function handleExport(): Promise<void> {
    const json = await exportCatalogJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `saleator-catalogue-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showFeedback('Catalogue exporté en JSON.');
  }

  async function handleImportFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importCatalogJson(text);
      await loadCatalogState();
      showFeedback(`Importé : ${res.importedEntries} annonce(s) et ${res.importedLinks} lien(s).`);
    } catch (err) {
      errorMessage = `Import invalide : ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      input.value = '';
    }
  }

  async function handleClearCache(): Promise<void> {
    if (!window.confirm('Vider tout le catalogue local et les liens manuels ?')) return;
    await clearCatalog();
    await loadCatalogState();
    showFeedback('Catalogue local vidé.');
  }

  function statusLabel(status: ListingStatus): string {
    switch (status) {
      case 'active':
        return 'En ligne';
      case 'paused':
        return 'En pause';
      case 'sold':
        return 'Vendue';
      case 'reserved':
        return 'Réservée';
      default:
        return 'Inconnu';
    }
  }

  function statusPillClasses(status: ListingStatus): string {
    switch (status) {
      case 'active':
        return 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200';
      case 'sold':
        return 'bg-rose-100 dark:bg-rose-900/50 text-rose-800 dark:text-rose-200';
      case 'paused':
        return 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200';
      case 'reserved':
        return 'bg-indigo-100 dark:bg-indigo-900/50 text-indigo-800 dark:text-indigo-200';
      default:
        return 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300';
    }
  }

  function pairBadge(pair: ComparisonPair): { label: string; classes: string } {
    switch (pair.state) {
      case 'sold_conflict':
        return {
          label: 'À retirer !',
          classes: 'bg-rose-600 text-white',
        };
      case 'availability_diff':
        return {
          label: 'Statut ≠',
          classes: 'bg-indigo-600 text-white',
        };
      case 'price_diff':
        return {
          label: `Écart ${pair.priceDiff && pair.priceDiff > 0 ? '+' : ''}${pair.priceDiff ?? 0} €`,
          classes: 'bg-amber-500 text-white',
        };
      case 'vinted_only':
        return {
          label: 'Vinted seul',
          classes: 'bg-sky-100 dark:bg-sky-900/60 text-sky-800 dark:text-sky-200',
        };
      case 'leboncoin_only':
        return {
          label: 'LeBonCoin seul',
          classes: 'bg-orange-100 dark:bg-orange-900/60 text-orange-800 dark:text-orange-200',
        };
      case 'synced':
        return {
          label: 'Synchronisée',
          classes: 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200',
        };
    }
  }

  function matchSourceLabel(source: ComparisonPair['matchSource']): string {
    switch (source) {
      case 'manual':
        return 'Lien manuel';
      case 'ref_tag':
        return 'Tag [REF]';
      case 'title_suggestion':
        return 'Suggestion titre';
      default:
        return '';
    }
  }
</script>

<div class="flex flex-col gap-4">
  {#if feedbackMessage}
    <div
      class="flex items-center gap-2 p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-semibold"
    >
      <CheckCircle2 class="size-4 text-emerald-500 flex-shrink-0" />
      <span>{feedbackMessage}</span>
    </div>
  {/if}

  {#if errorMessage}
    <div
      role="alert"
      class="flex items-center gap-2 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs font-semibold"
    >
      <AlertTriangle class="size-4 text-rose-500 flex-shrink-0" />
      <span>{errorMessage}</span>
    </div>
  {/if}

  <!-- Card 1: Active Listing Comparison -->
  {#if currentListing && activeItemId}
    <BentoCard
      title="Annonce active vs concurrent"
      subtitle={`ID ${currentListing.source === 'vinted' ? 'Vinted' : 'LeBonCoin'} : ${activeItemId}`}
      variant="highlight"
    >
      <div class="flex flex-col gap-3 text-xs">
        {#if activePair && activePair.vinted && activePair.leboncoin}
          <div class="grid grid-cols-2 gap-2">
            <div
              class="p-2.5 rounded-2xl bg-white/80 dark:bg-gray-900/70 border border-sky-200/70 dark:border-sky-800/50 flex flex-col gap-1"
            >
              <div class="flex items-center justify-between">
                <span class="font-bold text-sky-600 dark:text-sky-400">Vinted</span>
                <span
                  class="px-1.5 py-0.5 rounded-full text-[10px] font-bold {statusPillClasses(
                    activePair.vinted.status,
                  )}"
                >
                  {statusLabel(activePair.vinted.status)}
                </span>
              </div>
              <span class="font-extrabold text-sm">{activePair.vinted.price.toFixed(2)} €</span>
              <span class="text-[11px] text-gray-500">{activePair.vinted.photosCount} photos</span>
              <a
                href={activePair.vinted.url}
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1 text-[11px] text-sky-600 dark:text-sky-400 font-semibold hover:underline mt-0.5"
              >
                Ouvrir <ExternalLink class="size-3" />
              </a>
            </div>

            <div
              class="p-2.5 rounded-2xl bg-white/80 dark:bg-gray-900/70 border border-orange-200/70 dark:border-orange-800/50 flex flex-col gap-1"
            >
              <div class="flex items-center justify-between">
                <span class="font-bold text-orange-600 dark:text-orange-400">LeBonCoin</span>
                <span
                  class="px-1.5 py-0.5 rounded-full text-[10px] font-bold {statusPillClasses(
                    activePair.leboncoin.status,
                  )}"
                >
                  {statusLabel(activePair.leboncoin.status)}
                </span>
              </div>
              <span class="font-extrabold text-sm">{activePair.leboncoin.price.toFixed(2)} €</span>
              <span class="text-[11px] text-gray-500">
                {activePair.leboncoin.photosCount} photos
              </span>
              <a
                href={activePair.leboncoin.url}
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1 text-[11px] text-orange-600 dark:text-orange-400 font-semibold hover:underline mt-0.5"
              >
                Ouvrir <ExternalLink class="size-3" />
              </a>
            </div>
          </div>

          {#if !activePair.vinted.competitorRef || activePair.vinted.competitorRef.platform !== 'leboncoin' || activePair.vinted.competitorRef.id !== activePair.leboncoin.platformItemId || !activePair.leboncoin.competitorRef || activePair.leboncoin.competitorRef.platform !== 'vinted' || activePair.leboncoin.competitorRef.id !== activePair.vinted.platformItemId}
            {@const missingOnVinted =
              !activePair.vinted.competitorRef ||
              activePair.vinted.competitorRef.platform !== 'leboncoin' ||
              activePair.vinted.competitorRef.id !== activePair.leboncoin.platformItemId}
            {@const missingOnLbc =
              !activePair.leboncoin.competitorRef ||
              activePair.leboncoin.competitorRef.platform !== 'vinted' ||
              activePair.leboncoin.competitorRef.id !== activePair.vinted.platformItemId}
            {@const vintedTagForLbc = formatCompetitorRefTag(
              'vinted',
              activePair.vinted.platformItemId,
            )}
            {@const lbcTagForVinted = formatCompetitorRefTag(
              'leboncoin',
              activePair.leboncoin.platformItemId,
            )}
            <div
              role="alert"
              class="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/70 text-amber-900 dark:text-amber-100 text-[11px] flex flex-col gap-1.5"
            >
              <span class="font-bold">🚨 Référence inter-site manquante dans le texte :</span>
              {#if missingOnVinted}
                <div class="flex items-center justify-between gap-2">
                  <span>Vinted : manque <code>{lbcTagForVinted}</code></span>
                  <div class="flex items-center gap-1">
                    {#if currentListing.source === 'vinted'}
                      <button
                        type="button"
                        onclick={() =>
                          activePair?.leboncoin &&
                          handleInsertRefOnActiveTab(
                            'leboncoin',
                            activePair.leboncoin.platformItemId,
                          )}
                        class="px-2 py-0.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold"
                      >
                        Ajouter
                      </button>
                    {/if}
                    <button
                      type="button"
                      onclick={() =>
                        activePair?.leboncoin &&
                        handleCopyRefTag('leboncoin', activePair.leboncoin.platformItemId)}
                      class="px-2 py-0.5 rounded-lg bg-white dark:bg-gray-800 border border-amber-300 dark:border-amber-700 font-semibold"
                    >
                      Copier
                    </button>
                  </div>
                </div>
              {/if}
              {#if missingOnLbc}
                <div class="flex items-center justify-between gap-2">
                  <span>LeBonCoin : manque <code>{vintedTagForLbc}</code></span>
                  <div class="flex items-center gap-1">
                    {#if currentListing.source === 'leboncoin'}
                      <button
                        type="button"
                        onclick={() =>
                          activePair?.vinted &&
                          handleInsertRefOnActiveTab('vinted', activePair.vinted.platformItemId)}
                        class="px-2 py-0.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold"
                      >
                        Ajouter
                      </button>
                    {/if}
                    <button
                      type="button"
                      onclick={() =>
                        activePair?.vinted &&
                        handleCopyRefTag('vinted', activePair.vinted.platformItemId)}
                      class="px-2 py-0.5 rounded-lg bg-white dark:bg-gray-800 border border-amber-300 dark:border-amber-700 font-semibold"
                    >
                      Copier
                    </button>
                  </div>
                </div>
              {/if}
            </div>
          {:else}
            <div
              class="px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200 text-[11px] font-semibold"
            >
              ✅ Références inter-sites présentes des deux côtés
            </div>
          {/if}

          <div class="flex items-center justify-between gap-2 pt-1">
            <span class="text-[11px] font-semibold text-gray-600 dark:text-gray-300">
              {#if activePair.state === 'sold_conflict'}
                ⚠️ Vendue d'un côté, encore active de l'autre !
              {:else if activePair.state === 'availability_diff'}
                ⚠️ Statut de disponibilité différent entre les deux sites
              {:else if activePair.state === 'price_diff'}
                Écart de prix : {activePair.priceDiff} € (Vinted − LBC)
              {:else}
                ✅ Prix et disponibilité alignés
              {/if}
            </span>

            <div class="flex items-center gap-1.5">
              <button
                type="button"
                onclick={() => activePair && handleRemoveFromStock(pairEntryKeys(activePair))}
                class="inline-flex items-center gap-1 px-2 py-1 rounded-xl bg-white/80 dark:bg-gray-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[11px] font-semibold"
                title="Retirer du comparateur (vendue à côté ou pas la vôtre)"
              >
                <Trash2 class="size-3" />
                Supprimer des stocks
              </button>

              {#if activePair.matchSource === 'manual'}
                <button
                  type="button"
                  onclick={() => activePair && handleUnlink(activePair)}
                  class="inline-flex items-center gap-1 px-2 py-1 rounded-xl bg-white/80 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:text-rose-600 text-[11px] font-semibold"
                >
                  <Link2Off class="size-3" />
                  Supprimer le lien manuel
                </button>
              {/if}
            </div>
          </div>
        {:else}
          <p class="text-[11px] text-indigo-900/80 dark:text-indigo-200/80">
            Aucun équivalent concurrent encore lié à cette annonce.
          </p>

          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onclick={() => handleCopyRefTag(currentListing.source, activeItemId)}
              class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-gray-800 text-indigo-900 dark:text-indigo-100 border border-indigo-200 dark:border-indigo-700 font-semibold text-[11px] hover:bg-indigo-50 dark:hover:bg-gray-700"
            >
              <Copy class="size-3.5" />
              Copier {formatCompetitorRefTag(currentListing.source, activeItemId)}
            </button>

            {#if activeEntryKey}
              <button
                type="button"
                onclick={() => activeEntryKey && handleRemoveFromStock([activeEntryKey])}
                class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-gray-800 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800 font-semibold text-[11px] hover:bg-rose-50 dark:hover:bg-rose-950/40"
                title="Retirer du comparateur (vendue à côté ou pas la vôtre)"
              >
                <Trash2 class="size-3.5" />
                Supprimer des stocks
              </button>
            {/if}

            {#if linkCandidates.length > 0}
              <div class="flex items-center gap-1.5 flex-1 min-w-[180px]">
                <select
                  bind:value={selectedLinkTargetId}
                  aria-label="Choisir l'annonce concurrente à lier"
                  class="flex-1 bg-white dark:bg-gray-800 border border-indigo-200 dark:border-indigo-700 rounded-xl px-2 py-1.5 text-[11px] font-medium"
                >
                  <option value="">Lier à une annonce en cache…</option>
                  {#each linkCandidates as cand (cand.key)}
                    <option value={cand.platformItemId}>
                      {cand.title.slice(0, 32)} ({cand.price} €)
                    </option>
                  {/each}
                </select>
                <button
                  type="button"
                  disabled={!selectedLinkTargetId}
                  onclick={handleLinkActiveWithSelected}
                  aria-label="Lier à l'annonce sélectionnée"
                  title="Lier à l'annonce sélectionnée"
                  class="px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] disabled:opacity-50"
                >
                  <Link2 class="size-3.5" />
                </button>
              </div>
            {/if}
          </div>
        {/if}
      </div>
    </BentoCard>
  {/if}

  <!-- Card 2: Cache Controls & Global Stock Overview -->
  <BentoCard
    title="Comparateur de stock"
    subtitle={`Cache : ${vintedCount} Vinted • ${leboncoinCount} LeBonCoin`}
    badge={`${report.summary.totalPairs}`}
    badgeColor="blue"
  >
    <div class="flex flex-col gap-3 text-xs">
      <!-- Scan & Tag Toggle -->
      <div class="grid grid-cols-2 gap-2">
        <button
          type="button"
          onclick={handleScanActiveTab}
          disabled={isScanning}
          class="py-2.5 px-3 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs transition-all active:scale-[0.98] disabled:opacity-60"
        >
          <RefreshCw class={`size-3.5 ${isScanning ? 'animate-spin' : ''}`} />
          {isScanning ? 'Scan...' : "Scanner l'onglet"}
        </button>

        <button
          type="button"
          onclick={handleToggleRefTag}
          aria-pressed={refTagEnabled}
          class="py-2.5 px-3 rounded-2xl border font-bold text-xs flex items-center justify-center gap-1.5 transition-colors {refTagEnabled
            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
            : 'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300'}"
          title="Ajoute automatiquement [REF:V...] ou [REF:L...] en bas de description lors d'un cross-post"
        >
          <Tag class="size-3.5" />
          Tag [REF] : {refTagEnabled ? 'ON' : 'OFF'}
        </button>
      </div>

      <p class="text-[11px] text-gray-500 dark:text-gray-400 leading-snug">
        Chaque annonce visitée ou éditée (`/editer` ou `/edit`) est mise en cache automatiquement.
        Vous pouvez aussi scanner votre Dressing Vinted ou Mes annonces LeBonCoin.
      </p>

      <!-- Filter Pills -->
      <div class="flex flex-wrap gap-1.5">
        <button
          type="button"
          onclick={() => (activeFilter = 'all')}
          class="px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors {activeFilter ===
          'all'
            ? 'bg-gray-900 dark:bg-white text-white dark:text-gray-900'
            : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'}"
        >
          Tous ({report.summary.totalPairs})
        </button>
        <button
          type="button"
          onclick={() => (activeFilter = 'sold_conflict')}
          class="px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors {activeFilter ===
          'sold_conflict'
            ? 'bg-rose-600 text-white'
            : report.summary.soldConflicts > 0
              ? 'bg-rose-100 dark:bg-rose-900/50 text-rose-800 dark:text-rose-200'
              : 'bg-gray-100 dark:bg-gray-800 text-gray-500'}"
        >
          À retirer ({report.summary.soldConflicts})
        </button>
        <button
          type="button"
          onclick={() => (activeFilter = 'availability_diff')}
          class="px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors {activeFilter ===
          'availability_diff'
            ? 'bg-indigo-600 text-white'
            : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'}"
        >
          Statut ≠ ({report.summary.availabilityDiffs})
        </button>
        <button
          type="button"
          onclick={() => (activeFilter = 'price_diff')}
          class="px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors {activeFilter ===
          'price_diff'
            ? 'bg-amber-500 text-white'
            : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'}"
        >
          Prix ≠ ({report.summary.priceDiffs})
        </button>
        <button
          type="button"
          onclick={() => (activeFilter = 'vinted_only')}
          class="px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors {activeFilter ===
          'vinted_only'
            ? 'bg-sky-600 text-white'
            : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'}"
        >
          Vinted seul ({report.summary.vintedOnly})
        </button>
        <button
          type="button"
          onclick={() => (activeFilter = 'leboncoin_only')}
          class="px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors {activeFilter ===
          'leboncoin_only'
            ? 'bg-orange-600 text-white'
            : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'}"
        >
          LBC seul ({report.summary.leboncoinOnly})
        </button>
        <button
          type="button"
          onclick={() => (activeFilter = 'synced')}
          class="px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors {activeFilter ===
          'synced'
            ? 'bg-emerald-600 text-white'
            : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'}"
        >
          Sync ({report.summary.synced})
        </button>
      </div>

      <!-- Search Input -->
      <div class="relative">
        <Search
          aria-hidden="true"
          class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-gray-400 dark:text-gray-500"
        />
        <input
          type="text"
          bind:value={searchQuery}
          placeholder="Rechercher par titre ou ID…"
          aria-label="Rechercher dans le comparateur de stock"
          class="w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 pl-8 pr-8 py-2 text-xs font-medium text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
        />
        {#if searchQuery.length > 0}
          <button
            type="button"
            onclick={() => (searchQuery = '')}
            aria-label="Effacer la recherche"
            title="Effacer la recherche"
            class="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-200/70 dark:hover:bg-gray-700 transition-colors"
          >
            <X class="size-3.5" />
          </button>
        {/if}
      </div>

      <!-- Comparison List -->
      {#if filteredPairs.length === 0}
        <div
          class="py-6 text-center text-gray-400 dark:text-gray-500 flex flex-col items-center gap-2"
        >
          <Scale class="size-6 opacity-60" />
          <p class="text-xs">
            {#if entries.length === 0}
              Aucune annonce en cache. Ouvrez vos annonces ou scannez une liste.
            {:else if searchQuery.trim().length > 0}
              Aucune annonce ne correspond à cette recherche.
            {:else}
              Aucune annonce ne correspond à ce filtre.
            {/if}
          </p>
        </div>
      {:else}
        <div class="flex flex-col gap-2.5 max-h-[380px] overflow-y-auto pr-1">
          {#each filteredPairs as pair (pair.pairKey)}
            {@const badge = pairBadge(pair)}
            <div
              class="p-3 rounded-2xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/70 dark:border-gray-700/70 flex flex-col gap-2"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold {badge.classes}">
                  {badge.label}
                </span>
                {#if pair.matchSource !== 'unmatched'}
                  <div class="flex items-center gap-1.5">
                    {#if pair.vinted && pair.leboncoin}
                      {@const vRefOk =
                        pair.vinted.competitorRef?.platform === 'leboncoin' &&
                        pair.vinted.competitorRef.id === pair.leboncoin.platformItemId}
                      {@const lRefOk =
                        pair.leboncoin.competitorRef?.platform === 'vinted' &&
                        pair.leboncoin.competitorRef.id === pair.vinted.platformItemId}
                      <span
                        class="text-[10px] font-semibold {vRefOk && lRefOk
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'}"
                        title={vRefOk && lRefOk
                          ? 'Tags [REF] présents des deux côtés'
                          : 'Tag [REF] absent sur au moins un des deux sites'}
                      >
                        {vRefOk && lRefOk ? '✅ Réf.' : '🚨 Réf.'}
                      </span>
                    {/if}
                    <span class="text-[10px] text-gray-400 font-medium">
                      {matchSourceLabel(pair.matchSource)}
                    </span>
                  </div>
                {/if}
              </div>

              {#if pair.vinted}
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span
                      class="px-1.5 py-0.5 rounded-md bg-sky-500 text-white text-[10px] font-bold flex-shrink-0"
                    >
                      V
                    </span>
                    <a
                      href={pair.vinted.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="font-semibold truncate hover:underline text-gray-900 dark:text-gray-100"
                      title={pair.vinted.title}
                    >
                      {pair.vinted.title}
                    </a>
                  </div>
                  <div class="flex items-center gap-1.5 flex-shrink-0">
                    <span class="font-bold">{pair.vinted.price.toFixed(2)} €</span>
                    <span
                      class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold {statusPillClasses(
                        pair.vinted.status,
                      )}"
                    >
                      {statusLabel(pair.vinted.status)}
                    </span>
                    <button
                      type="button"
                      onclick={() => pair.vinted && handleRemoveFromStock([pair.vinted.key])}
                      aria-label="Supprimer cette annonce Vinted des stocks"
                      title="Supprimer cette annonce Vinted des stocks"
                      class="p-1 rounded-lg text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                    >
                      <Trash2 class="size-3" />
                    </button>
                  </div>
                </div>
              {/if}

              {#if pair.leboncoin}
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span
                      class="px-1.5 py-0.5 rounded-md bg-orange-500 text-white text-[10px] font-bold flex-shrink-0"
                    >
                      L
                    </span>
                    <a
                      href={pair.leboncoin.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="font-semibold truncate hover:underline text-gray-900 dark:text-gray-100"
                      title={pair.leboncoin.title}
                    >
                      {pair.leboncoin.title}
                    </a>
                  </div>
                  <div class="flex items-center gap-1.5 flex-shrink-0">
                    <span class="font-bold">{pair.leboncoin.price.toFixed(2)} €</span>
                    <span
                      class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold {statusPillClasses(
                        pair.leboncoin.status,
                      )}"
                    >
                      {statusLabel(pair.leboncoin.status)}
                    </span>
                    <button
                      type="button"
                      onclick={() => pair.leboncoin && handleRemoveFromStock([pair.leboncoin.key])}
                      aria-label="Supprimer cette annonce LeBonCoin des stocks"
                      title="Supprimer cette annonce LeBonCoin des stocks"
                      class="p-1 rounded-lg text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                    >
                      <Trash2 class="size-3" />
                    </button>
                  </div>
                </div>
              {/if}

              <!-- Pair Actions -->
              <div
                class="flex items-center justify-end gap-1.5 pt-1 border-t border-gray-200/60 dark:border-gray-700/60"
              >
                <button
                  type="button"
                  onclick={() => handleRemoveFromStock(pairEntryKeys(pair))}
                  class="mr-auto inline-flex items-center gap-1 px-2 py-1 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[10px] font-semibold transition-colors"
                  title="Retirer du comparateur (vendue à côté ou pas la vôtre)"
                >
                  <Trash2 class="size-3" />
                  Supprimer des stocks
                </button>
                {#if pair.matchSource === 'title_suggestion'}
                  <button
                    type="button"
                    onclick={() => handleConfirmSuggestion(pair)}
                    class="px-2 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold"
                  >
                    Confirmer le lien
                  </button>
                {:else if pair.matchSource === 'manual' && pair.vinted && pair.leboncoin}
                  <button
                    type="button"
                    onclick={() => handleUnlink(pair)}
                    class="px-2 py-1 rounded-xl bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 text-[10px] font-semibold"
                  >
                    Délier
                  </button>
                {/if}

                {#if pair.state === 'vinted_only' && pair.vinted?.listing}
                  {@const cachedListing = pair.vinted.listing}
                  {@const currentPrice = pair.vinted.price}
                  <button
                    type="button"
                    onclick={() =>
                      oncrosspost({ ...cachedListing, price: currentPrice }, 'leboncoin')}
                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-[10px] font-bold"
                  >
                    <ArrowLeftRight class="size-3" />
                    Publier sur LBC
                  </button>
                {:else if pair.state === 'leboncoin_only' && pair.leboncoin?.listing}
                  {@const cachedListing = pair.leboncoin.listing}
                  {@const currentPrice = pair.leboncoin.price}
                  <button
                    type="button"
                    onclick={() => oncrosspost({ ...cachedListing, price: currentPrice }, 'vinted')}
                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-sky-500 hover:bg-sky-600 text-white text-[10px] font-bold"
                  >
                    <ArrowLeftRight class="size-3" />
                    Publier sur Vinted
                  </button>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      {/if}

      <!-- Export / Import / Clear Footer -->
      <div
        class="flex items-center justify-between gap-2 pt-2 border-t border-gray-100 dark:border-gray-800"
      >
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            onclick={handleExport}
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 text-[11px] font-semibold"
          >
            <Download class="size-3" />
            Export
          </button>
          <button
            type="button"
            onclick={() => fileInputEl?.click()}
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 text-[11px] font-semibold"
          >
            <Upload class="size-3" />
            Import
          </button>
          <input
            bind:this={fileInputEl}
            type="file"
            accept="application/json"
            onchange={handleImportFile}
            class="sr-only"
            aria-label="Importer un catalogue JSON"
          />
        </div>

        {#if entries.length > 0}
          <button
            type="button"
            onclick={handleClearCache}
            class="inline-flex items-center gap-1 px-2 py-1.5 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[11px] font-semibold"
          >
            <Trash2 class="size-3" />
            Vider
          </button>
        {/if}
      </div>
    </div>
  </BentoCard>
</div>
