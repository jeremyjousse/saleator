<script lang="ts">
  import { onMount } from 'svelte';
  import type { NormalizedListing, Platform } from '../../src/types/listing';
  import {
    getStoredListing,
    setStoredListing,
    getStoredHistory,
    addToHistory,
    getSourcePlatform,
    setSourcePlatform,
    getTargetPlatform,
    setTargetPlatform,
    getStoredDarkMode,
    setStoredDarkMode,
    STORAGE_KEYS,
  } from '../../src/services/storage';
  import { sendMessageToActiveTab } from '../../src/services/messaging';

  import BentoCard from '../../src/components/BentoCard.svelte';
  import PlatformSwitch from '../../src/components/PlatformSwitch.svelte';
  import ListingCard from '../../src/components/ListingCard.svelte';
  import MappingEditor from '../../src/components/MappingEditor.svelte';
  import HistoryWidget from '../../src/components/HistoryWidget.svelte';
  import NoGoSettingsCard from '../../src/components/NoGoSettingsCard.svelte';
  import ComparisonPanel from '../../src/components/ComparisonPanel.svelte';
  import RenewerPanel from '../../src/components/RenewerPanel.svelte';
  import {
    CATALOG_ENTRIES_KEY,
    MANUAL_LINKS_KEY,
    catalogEntryFromListing,
    clearPendingRenewal,
    getCatalogEntries,
    getManualLinks,
    upsertCatalogEntry,
    remapCatalogRenewal,
  } from '../../src/services/catalog-storage';
  import {
    buildComparisonReport,
    extractPlatformItemId,
    formatCompetitorRefTag,
    matchesListingItemId,
    parseCompetitorRef,
    upsertCompetitorRefInDescription,
    type CatalogEntry,
    type ManualLink,
  } from '../../src/services/cross-ref';

  import {
    Sparkles,
    Sun,
    Moon,
    ArrowUpRight,
    RefreshCw,
    CheckCircle2,
    AlertCircle,
    Copy,
    RotateCcw,
    CopyPlus,
    Scale,
  } from 'lucide-svelte';

  // Svelte 5 Runes State
  let activeTab = $state<'transfer' | 'compare' | 'renew'>('transfer');
  let conflictCount = $state(0);
  let catalogEntries = $state.raw<CatalogEntry[]>([]);
  let manualLinks = $state.raw<ManualLink[]>([]);
  let currentListing = $state<NormalizedListing | null>(null);
  let sourcePlatform = $state<Platform>('vinted');
  let targetPlatform = $state<Platform>('leboncoin');
  let history = $state<NormalizedListing[]>([]);
  let isDarkMode = $state(false);
  let isExtracting = $state(false);
  let isTransferring = $state(false);
  let statusMessage = $state<string | null>(null);
  let errorMessage = $state<string | null>(null);

  const currentRefCheck = $derived.by(() => {
    if (!currentListing) return null;
    const competitorPlatform: Platform =
      currentListing.source === 'vinted' ? 'leboncoin' : 'vinted';
    const foundRef = currentListing.competitorRef ?? parseCompetitorRef(currentListing.description);
    const localId =
      currentListing.platformItemId ??
      extractPlatformItemId(currentListing.originalUrl, currentListing.source);
    const report = buildComparisonReport(catalogEntries, manualLinks);
    const pair = localId
      ? report.pairs.find((p) =>
          currentListing?.source === 'vinted'
            ? p.vinted?.platformItemId === localId
            : p.leboncoin?.platformItemId === localId,
        )
      : undefined;
    const competitorEntry = pair
      ? currentListing.source === 'vinted'
        ? pair.leboncoin
        : pair.vinted
      : undefined;
    const expectedCompetitorId = competitorEntry?.platformItemId;
    const expectedTag = expectedCompetitorId
      ? formatCompetitorRefTag(competitorPlatform, expectedCompetitorId)
      : undefined;
    const hasMatchingRef = Boolean(
      foundRef &&
      foundRef.platform === competitorPlatform &&
      (!expectedCompetitorId || foundRef.id === expectedCompetitorId),
    );

    return {
      competitorPlatform,
      foundRef,
      expectedCompetitorId,
      expectedTag,
      hasMatchingRef,
    };
  });

  async function refreshConflictCount() {
    const [entries, links] = await Promise.all([getCatalogEntries(), getManualLinks()]);
    catalogEntries = entries;
    manualLinks = links;
    conflictCount = buildComparisonReport(entries, links).summary.soldConflicts;
  }

  onMount(() => {
    void (async () => {
      isDarkMode = await getStoredDarkMode();
      applyDarkMode(isDarkMode);

      currentListing = await getStoredListing();
      sourcePlatform = await getSourcePlatform();
      targetPlatform = await getTargetPlatform();
      history = await getStoredHistory();
      await refreshConflictCount();
    })();

    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName === 'local' && STORAGE_KEYS.HISTORY in changes) {
        void getStoredHistory()
          .then((items) => (history = items))
          .catch((error: unknown) => {
            errorMessage = error instanceof Error ? error.message : 'Historique indisponible.';
          });
      }
      if (areaName === 'local' && STORAGE_KEYS.CURRENT_LISTING in changes) {
        void getStoredListing()
          .then((listing) => (currentListing = listing))
          .catch((error: unknown) => {
            errorMessage =
              error instanceof Error ? error.message : 'Annonce sélectionnée indisponible.';
          });
      }
      if (areaName === 'local' && (CATALOG_ENTRIES_KEY in changes || MANUAL_LINKS_KEY in changes)) {
        void refreshConflictCount();
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(onStorageChange);
    }

    return () => {
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(onStorageChange);
      }
    };
  });

  function applyDarkMode(enabled: boolean) {
    if (enabled) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }

  async function toggleDarkMode() {
    isDarkMode = !isDarkMode;
    applyDarkMode(isDarkMode);
    await setStoredDarkMode(isDarkMode);
  }

  async function handleSwapPlatforms() {
    const prevSource = sourcePlatform;
    sourcePlatform = targetPlatform;
    targetPlatform = prevSource;
    await Promise.all([setSourcePlatform(sourcePlatform), setTargetPlatform(targetPlatform)]);
  }

  async function handleToggleSource() {
    sourcePlatform = sourcePlatform === 'vinted' ? 'leboncoin' : 'vinted';
    await setSourcePlatform(sourcePlatform);
  }

  async function handleToggleTarget() {
    targetPlatform = targetPlatform === 'vinted' ? 'leboncoin' : 'vinted';
    await setTargetPlatform(targetPlatform);
  }

  async function handleExtractFromActiveTab() {
    isExtracting = true;
    errorMessage = null;
    statusMessage = 'Extraction en cours...';

    try {
      const response = await sendMessageToActiveTab<{
        success: boolean;
        listing?: NormalizedListing;
        isOwnListing?: boolean;
        error?: string;
      }>({ type: 'EXTRACT_LISTING' });

      if (response && response.success && response.listing) {
        currentListing = response.listing;
        sourcePlatform = currentListing.source;
        const snapshot = $state.snapshot(currentListing);
        const catalogEntry =
          response.isOwnListing !== false ? catalogEntryFromListing(snapshot) : null;
        await Promise.all([
          setStoredListing(snapshot),
          setSourcePlatform(sourcePlatform),
          addToHistory(snapshot),
          catalogEntry ? upsertCatalogEntry(catalogEntry) : Promise.resolve([]),
        ]);
        history = await getStoredHistory();
        statusMessage = 'Annonce extraite avec succès !';
      } else {
        errorMessage =
          response?.error ||
          "Impossible d'extraire l'annonce. Êtes-vous bien sur une page d'annonce Vinted ou LeBonCoin ?";
        statusMessage = null;
      }
    } catch (err) {
      errorMessage = `Erreur: ${err instanceof Error ? err.message : String(err)}`;
      statusMessage = null;
    } finally {
      isExtracting = false;
      setTimeout(() => (statusMessage = null), 4000);
    }
  }

  async function handleTransferToTarget() {
    if (!currentListing) return;

    isTransferring = true;
    errorMessage = null;
    statusMessage = `Ouverture de ${targetPlatform === 'leboncoin' ? 'LeBonCoin' : 'Vinted'}...`;

    try {
      const snapshot = $state.snapshot(currentListing);
      await setStoredListing(snapshot);
      await setTargetPlatform(targetPlatform);

      const response: unknown = await chrome.runtime.sendMessage({
        type: 'OPEN_TARGET_PLATFORM',
        target: targetPlatform,
        listing: snapshot,
      });

      if (
        response &&
        typeof response === 'object' &&
        'success' in response &&
        response.success === true
      ) {
        statusMessage = 'Page cible ouverte. Cliquez sur la pastille flottante pour remplir !';
      } else {
        const errMsg =
          response &&
          typeof response === 'object' &&
          'error' in response &&
          typeof response.error === 'string'
            ? response.error
            : 'Impossible d’ouvrir la plateforme cible.';
        errorMessage = `Erreur de transfert: ${errMsg}`;
        statusMessage = null;
      }
    } catch (err) {
      errorMessage = `Erreur de transfert: ${err instanceof Error ? err.message : String(err)}`;
      statusMessage = null;
    } finally {
      isTransferring = false;
    }
  }

  async function handleDuplicateOnVinted() {
    if (!currentListing) return;

    isTransferring = true;
    errorMessage = null;
    statusMessage = 'Ouverture du nouvel onglet Vinted...';

    try {
      const snapshot = $state.snapshot(currentListing);

      const response: unknown = await chrome.runtime.sendMessage({
        type: 'DUPLICATE_VINTED_LISTING',
        listing: snapshot,
      });

      if (
        response &&
        typeof response === 'object' &&
        'success' in response &&
        response.success === true
      ) {
        sourcePlatform = 'vinted';
        targetPlatform = 'vinted';
        statusMessage = 'Nouvel onglet Vinted ouvert. Cliquez sur la pastille pour tout remplir !';
      } else {
        const errMsg =
          response &&
          typeof response === 'object' &&
          'error' in response &&
          typeof response.error === 'string'
            ? response.error
            : 'Impossible de dupliquer l’annonce.';
        errorMessage = `Erreur de duplication: ${errMsg}`;
        statusMessage = null;
      }
    } catch (err) {
      errorMessage = `Erreur de duplication: ${err instanceof Error ? err.message : String(err)}`;
      statusMessage = null;
    } finally {
      isTransferring = false;
    }
  }

  async function handleFillStep(step?: 'title' | 'photos' | 'details') {
    if (!currentListing) return;

    isTransferring = true;
    errorMessage = null;
    statusMessage = step ? `Injection de l'étape ${step}...` : "Injection de l'étape active...";

    try {
      const response = await sendMessageToActiveTab<{
        success: boolean;
        message: string;
        step?: string;
      }>({
        type: 'FILL_FORM',
        listing: $state.snapshot(currentListing),
        step,
      });

      if (response && response.success) {
        statusMessage = response.message || 'Formulaire rempli avec succès !';
      } else {
        errorMessage = response?.message || 'Impossible de remplir le formulaire sur cette page.';
        statusMessage = null;
      }
    } catch (err) {
      errorMessage = `Erreur: ${err instanceof Error ? err.message : String(err)}`;
      statusMessage = null;
    } finally {
      isTransferring = false;
    }
  }

  function handleSelectHistoryItem(item: NormalizedListing) {
    currentListing = item;
    sourcePlatform = item.source;
    void setStoredListing(item);
    void setSourcePlatform(item.source);
  }

  function handleUpdateListing(updated: NormalizedListing) {
    currentListing = updated;
    void setStoredListing($state.snapshot(updated));
  }

  async function handleInsertRefOnActiveTab(competitorPlatform: Platform, competitorId: string) {
    errorMessage = null;
    try {
      const expectedItemId = currentListing
        ? (currentListing.platformItemId ??
          extractPlatformItemId(currentListing.originalUrl, currentListing.source) ??
          undefined)
        : undefined;
      const response = await sendMessageToActiveTab<{
        success: boolean;
        message?: string;
      }>({
        type: 'INSERT_COMPETITOR_REF',
        competitorPlatform,
        competitorId,
        expectedPlatform: currentListing?.source,
        expectedItemId,
      });

      if (response?.success) {
        if (currentListing) {
          const updated: NormalizedListing = {
            ...$state.snapshot(currentListing),
            description: upsertCompetitorRefInDescription(
              currentListing.description,
              competitorPlatform,
              competitorId,
            ),
            competitorRef: { platform: competitorPlatform, id: competitorId },
          };
          currentListing = updated;
          await setStoredListing(updated);
          const entry = catalogEntryFromListing(updated);
          if (entry) await upsertCatalogEntry(entry);
        }
        statusMessage = response.message || 'Référence inter-site ajoutée dans la description !';
      } else {
        errorMessage =
          response?.message ||
          "Ouvrez la page d'édition (/editer ou /edit) de l'annonce pour insérer la référence.";
      }
    } catch (err) {
      errorMessage = `Erreur insertion référence : ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async function handleCopyTag(tag: string) {
    try {
      await navigator.clipboard.writeText(tag);
      statusMessage = `Tag ${tag} copié dans le presse-papiers !`;
    } catch {
      errorMessage = `Copiez manuellement : ${tag}`;
    }
  }

  async function handleCrossPostFromComparator(listing: NormalizedListing, target: Platform) {
    currentListing = listing;
    sourcePlatform = listing.source;
    targetPlatform = target;
    activeTab = 'transfer';
    await Promise.all([
      setStoredListing(listing),
      setSourcePlatform(listing.source),
      setTargetPlatform(target),
    ]);
    await handleTransferToTarget();
  }

  async function handlePrepareRenewal(entry: CatalogEntry) {
    const plainEntry = $state.snapshot(entry);
    currentListing = plainEntry.listing ?? null;
    sourcePlatform = plainEntry.platform;
    targetPlatform = plainEntry.platform;
    await Promise.all([
      setStoredListing(plainEntry.listing ?? null),
      setSourcePlatform(plainEntry.platform),
      setTargetPlatform(plainEntry.platform),
    ]);

    const response: unknown = await chrome.runtime.sendMessage({
      type: 'OPEN_RENEWAL_PLATFORM',
      target: plainEntry.platform,
      listing: plainEntry.listing,
      oldItemId: plainEntry.platformItemId,
    });

    if (
      !response ||
      typeof response !== 'object' ||
      !('success' in response) ||
      response.success !== true
    ) {
      const message =
        response &&
        typeof response === 'object' &&
        'error' in response &&
        typeof response.error === 'string'
          ? response.error
          : 'Impossible d’ouvrir le formulaire de renouvellement.';
      throw new Error(message);
    }

    statusMessage =
      plainEntry.platform === 'vinted'
        ? 'Formulaire Vinted ouvert. Remplissez-le sans le valider.'
        : 'Formulaire LeBonCoin ouvert. Remplissez-le sans le valider.';
  }

  async function handleCompleteRenewal(entry: CatalogEntry, newUrl: string, newId: string) {
    const plainEntry = $state.snapshot(entry);
    const remapped = await remapCatalogRenewal(plainEntry, newUrl, newId);
    if (
      currentListing &&
      matchesListingItemId(currentListing, plainEntry.platform, plainEntry.platformItemId)
    ) {
      const renewedEntry = remapped.entries.find(
        (item) => item.key === `${plainEntry.platform}:${newId}`,
      );
      currentListing = renewedEntry?.listing ?? null;
    }
    await refreshConflictCount();
    statusMessage = 'Renouvellement finalisé. Références locales remappées.';
  }

  async function handleCancelRenewal() {
    await clearPendingRenewal();
  }

  async function handleResetAll() {
    currentListing = null;
    statusMessage = 'Réinitialisation effectuée.';
    errorMessage = null;
    isExtracting = false;
    isTransferring = false;
    await setStoredListing(null);
    setTimeout(() => {
      if (statusMessage === 'Réinitialisation effectuée.') {
        statusMessage = null;
      }
    }, 2000);
  }
</script>

<main class="flex flex-col min-h-screen p-4 max-w-md mx-auto gap-4">
  <!-- Header Bar -->
  <header class="flex items-center justify-between px-1">
    <div class="flex items-center gap-2">
      <img
        src="./logo.svg"
        alt="Saleator"
        class="size-9 rounded-2xl shadow-md shadow-emerald-950/20"
      />
      <div>
        <h1 class="font-extrabold text-lg tracking-tight">Saleator</h1>
        <p class="text-[11px] text-gray-500 dark:text-gray-400 font-medium">
          Duplicateur Vinted ⇄ LeBonCoin
        </p>
      </div>
    </div>

    <div class="flex items-center gap-1.5">
      {#if currentListing || errorMessage}
        <button
          type="button"
          onclick={handleResetAll}
          class="p-2.5 rounded-2xl bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 hover:text-rose-500 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-gray-200/60 dark:border-gray-700/60 transition-colors shadow-xs"
          aria-label="Réinitialiser"
          title="Réinitialiser à zéro"
        >
          <RotateCcw class="size-4" />
        </button>
      {/if}

      <!-- Theme toggle -->
      <button
        type="button"
        onclick={toggleDarkMode}
        class="p-2.5 rounded-2xl bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 border border-gray-200/60 dark:border-gray-700/60 transition-colors shadow-xs"
        aria-label="Basculer Dark Mode"
      >
        {#if isDarkMode}
          <Sun class="size-4 text-amber-400" />
        {:else}
          <Moon class="size-4 text-indigo-500" />
        {/if}
      </button>
    </div>
  </header>

  <!-- Status / Alert Banners -->
  {#if statusMessage}
    <div
      class="flex items-center gap-2.5 p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-semibold animate-in fade-in"
    >
      <CheckCircle2 class="size-4 text-emerald-500 flex-shrink-0" />
      <span>{statusMessage}</span>
    </div>
  {/if}

  {#if errorMessage}
    <div
      class="flex items-center justify-between gap-2.5 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs font-semibold"
    >
      <div class="flex items-center gap-2">
        <AlertCircle class="size-4 text-rose-500 flex-shrink-0" />
        <span>{errorMessage}</span>
      </div>
      <button
        type="button"
        onclick={handleResetAll}
        class="px-2.5 py-1 rounded-xl bg-rose-200/80 dark:bg-rose-900/60 hover:bg-rose-300 dark:hover:bg-rose-800 text-rose-900 dark:text-rose-100 font-bold text-[11px] whitespace-nowrap transition-colors"
      >
        Repartir à 0
      </button>
    </div>
  {/if}

  <!-- Navigation Tabs -->
  <nav
    aria-label="Mode du panneau"
    class="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-gray-200/70 dark:bg-gray-800/90 border border-gray-200/60 dark:border-gray-700/60"
  >
    <button
      type="button"
      onclick={() => (activeTab = 'transfer')}
      aria-pressed={activeTab === 'transfer'}
      class="py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all {activeTab ===
      'transfer'
        ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-xs'
        : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'}"
    >
      <Sparkles class="size-3.5" />
      Transfert
    </button>
    <button
      type="button"
      onclick={() => (activeTab = 'compare')}
      aria-pressed={activeTab === 'compare'}
      class="py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all {activeTab ===
      'compare'
        ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-xs'
        : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'}"
    >
      <Scale class="size-3.5" />
      Comparateur
      {#if conflictCount > 0}
        <span class="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-extrabold">
          {conflictCount}
        </span>
      {/if}
    </button>
    <button
      type="button"
      onclick={() => (activeTab = 'renew')}
      aria-pressed={activeTab === 'renew'}
      class="py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all {activeTab ===
      'renew'
        ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-xs'
        : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'}"
    >
      <RefreshCw class="size-3.5" />
      Renouveler
    </button>
  </nav>

  <!-- Bento Grid Section -->
  {#if activeTab === 'renew'}
    <RenewerPanel
      entries={catalogEntries}
      onprepare={handlePrepareRenewal}
      oncomplete={handleCompleteRenewal}
      oncancel={handleCancelRenewal}
    />
  {:else if activeTab === 'compare'}
    <ComparisonPanel {currentListing} oncrosspost={handleCrossPostFromComparator} />
  {:else}
    <div class="grid grid-cols-1 gap-4">
      <!-- Card 1: Platform & Extract Control -->
      <BentoCard
        title="Plateformes & Capture"
        subtitle="Cliquez sur Source ou Cible pour choisir le sens"
      >
        <div class="flex flex-col gap-3 mt-2">
          <PlatformSwitch
            {sourcePlatform}
            {targetPlatform}
            ontoggle={handleSwapPlatforms}
            ontogglesource={handleToggleSource}
            ontoggletarget={handleToggleTarget}
          />

          <button
            type="button"
            onclick={handleExtractFromActiveTab}
            disabled={isExtracting}
            class="w-full py-3 px-4 rounded-2xl bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-600 hover:to-blue-700 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition-all active:scale-[0.98] disabled:opacity-60"
          >
            <RefreshCw class={`size-4 ${isExtracting ? 'animate-spin' : ''}`} />
            {isExtracting ? 'Analyse de la page...' : `Extraire depuis l'onglet actif`}
          </button>
        </div>
      </BentoCard>

      <!-- Card 2: Extracted Listing Details -->
      {#if currentListing}
        <BentoCard
          title="Annonce Détectée"
          subtitle={currentListing.source === 'vinted' ? 'Source Vinted' : 'Source LeBonCoin'}
          badge={`${currentListing.photos.length} photos`}
          badgeColor="green"
        >
          {#snippet headerAction()}
            <button
              type="button"
              onclick={handleResetAll}
              class="text-gray-400 hover:text-rose-500 p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
              title="Effacer et repartir à 0"
            >
              <RotateCcw class="size-3.5" />
            </button>
          {/snippet}
          <ListingCard listing={currentListing} onupdate={handleUpdateListing} />

          {#if currentRefCheck}
            {#if currentRefCheck.hasMatchingRef && currentRefCheck.foundRef}
              <div
                class="mt-3 flex items-center gap-2 p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200 text-[11px] font-semibold"
              >
                <span>
                  ✅ Référence inter-site présente :
                  {formatCompetitorRefTag(
                    currentRefCheck.foundRef.platform,
                    currentRefCheck.foundRef.id,
                  )}
                </span>
              </div>
            {:else}
              <div
                role="alert"
                class="mt-3 flex flex-col gap-2 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/70 text-amber-900 dark:text-amber-100 text-[11px] font-semibold"
              >
                <span>
                  🚨 Référence inter-site {currentRefCheck.expectedTag ?? '[REF:...]'} absente du texte
                  de l'annonce.
                </span>
                <div class="flex flex-wrap items-center gap-1.5">
                  {#if currentRefCheck.expectedCompetitorId && currentRefCheck.expectedTag}
                    <button
                      type="button"
                      onclick={() =>
                        currentRefCheck?.expectedCompetitorId &&
                        handleInsertRefOnActiveTab(
                          currentRefCheck.competitorPlatform,
                          currentRefCheck.expectedCompetitorId,
                        )}
                      class="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold"
                    >
                      Ajouter {currentRefCheck.expectedTag}
                    </button>
                    <button
                      type="button"
                      onclick={() =>
                        currentRefCheck?.expectedTag && handleCopyTag(currentRefCheck.expectedTag)}
                      class="px-2.5 py-1 rounded-lg bg-white dark:bg-gray-800 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100 font-semibold"
                    >
                      Copier
                    </button>
                  {:else}
                    <button
                      type="button"
                      onclick={() => (activeTab = 'compare')}
                      class="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold"
                    >
                      Lier dans le Comparateur
                    </button>
                  {/if}
                </div>
              </div>
            {/if}
          {/if}
        </BentoCard>

        <!-- Card 3: Mapping & Adjustments -->
        <BentoCard
          title="Mapping & Attributs"
          subtitle={`Adaptation pour ${targetPlatform === 'leboncoin' ? 'LeBonCoin' : 'Vinted'}`}
          variant="highlight"
        >
          <MappingEditor listing={currentListing} {targetPlatform} onchange={handleUpdateListing} />
        </BentoCard>

        <!-- Card 4: Action Transfer Button -->
        <BentoCard variant="lime">
          <div class="flex flex-col gap-2.5">
            <div class="flex items-center justify-between">
              <span
                class="text-xs font-bold uppercase tracking-wider text-lime-900 dark:text-lime-200"
              >
                Assistant de dépôt
              </span>
              <span class="text-xs text-lime-800/80 dark:text-lime-300 font-semibold">
                Vers {targetPlatform === 'leboncoin' ? 'LeBonCoin' : 'Vinted'}
              </span>
            </div>

            <div class="grid grid-cols-2 gap-2 mt-1">
              <button
                type="button"
                onclick={handleTransferToTarget}
                disabled={isTransferring}
                class="w-full py-3 px-3 rounded-2xl bg-lime-600 hover:bg-lime-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm transition-all active:scale-[0.98] disabled:opacity-60"
              >
                <ArrowUpRight class="size-4" />
                Ouvrir le formulaire
              </button>

              <button
                type="button"
                onclick={() => handleFillStep()}
                disabled={isTransferring}
                class="w-full py-3 px-3 rounded-2xl bg-lime-900/10 dark:bg-lime-200/10 hover:bg-lime-900/20 text-lime-950 dark:text-lime-100 font-bold text-xs flex items-center justify-center gap-1.5 border border-lime-800/20 transition-all active:scale-[0.98]"
                title="Détecte et injecte automatiquement sur l'onglet actif"
              >
                <Copy class="size-4" />
                {targetPlatform === 'vinted' ? 'Remplir sur Vinted' : 'Injecter cette étape'}
              </button>
            </div>

            {#if currentListing.source === 'vinted' && targetPlatform !== 'vinted'}
              <button
                type="button"
                onclick={handleDuplicateOnVinted}
                disabled={isTransferring}
                class="w-full py-2.5 px-3 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs transition-all active:scale-[0.98] disabled:opacity-60"
              >
                <CopyPlus class="size-4" />
                Dupliquer sur Vinted
              </button>
            {/if}

            {#if targetPlatform === 'leboncoin'}
              <!-- Wizard Quick Step Pills -->
              <div
                class="flex items-center justify-between gap-1.5 pt-2 border-t border-lime-800/20 text-[11px]"
              >
                <span class="font-medium text-lime-950/70 dark:text-lime-300/70"
                  >Étapes manuelles :</span
                >
                <div class="flex items-center gap-1">
                  <button
                    type="button"
                    onclick={() => handleFillStep('title')}
                    class="px-2 py-1 rounded-xl bg-white/70 dark:bg-gray-800/70 text-lime-950 dark:text-lime-200 font-semibold hover:bg-white dark:hover:bg-gray-800 transition-colors shadow-2xs"
                    title="Injecter le titre"
                  >
                    1. Titre
                  </button>
                  <button
                    type="button"
                    onclick={() => handleFillStep('photos')}
                    class="px-2 py-1 rounded-xl bg-white/70 dark:bg-gray-800/70 text-lime-950 dark:text-lime-200 font-semibold hover:bg-white dark:hover:bg-gray-800 transition-colors shadow-2xs"
                    title="Déposer les photos"
                  >
                    2. Photos ({currentListing.photos.length})
                  </button>
                  <button
                    type="button"
                    onclick={() => handleFillStep('details')}
                    class="px-2 py-1 rounded-xl bg-white/70 dark:bg-gray-800/70 text-lime-950 dark:text-lime-200 font-semibold hover:bg-white dark:hover:bg-gray-800 transition-colors shadow-2xs"
                    title="Injecter description et prix"
                  >
                    3. Détails
                  </button>
                </div>
              </div>
            {/if}
          </div>
        </BentoCard>
      {:else}
        <!-- Empty State Card -->
        <BentoCard variant="sky">
          <div class="flex flex-col items-center justify-center py-6 text-center gap-2">
            <div
              class="p-3 bg-sky-200/60 dark:bg-sky-900/40 rounded-2xl text-sky-700 dark:text-sky-300"
            >
              <Sparkles class="size-6" />
            </div>
            <h4 class="font-bold text-sm text-sky-950 dark:text-sky-100">Prêt pour l'extraction</h4>
            <p class="text-xs text-sky-900/70 dark:text-sky-300 max-w-xs">
              Ouvrez une annonce sur Vinted ou LeBonCoin, puis cliquez sur « Extraire depuis
              l'onglet actif ».
            </p>
          </div>
        </BentoCard>
      {/if}

      <!-- Card 5: NoGo Safeguard Settings -->
      <NoGoSettingsCard />

      <!-- Card 6: Recent History -->
      <BentoCard
        title="Historique Récent"
        subtitle="Vos dernières annonces extraites"
        badge={`${history.length}`}
        badgeColor="purple"
      >
        <HistoryWidget {history} onselect={handleSelectHistoryItem} />
      </BentoCard>
    </div>
  {/if}
</main>
