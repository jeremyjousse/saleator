<script lang="ts">
  import { ExternalLink, RefreshCw, Trash2 } from 'lucide-svelte';
  import type { Platform } from '../types/listing';
  import {
    extractPlatformItemId,
    filterRenewableCatalogEntries,
    matchesCatalogEntrySearch,
    sortCatalogEntriesOldestFirst,
    type CatalogEntry,
  } from '../services/cross-ref';

  interface Props {
    entries: CatalogEntry[];
    onprepare: (entry: CatalogEntry) => Promise<void>;
    oncomplete: (entry: CatalogEntry, newUrl: string, newId: string) => Promise<void>;
    oncancel?: () => Promise<void> | void;
  }

  let { entries, onprepare, oncomplete, oncancel }: Props = $props();
  let platform = $state<Platform>('vinted');
  let searchQuery = $state('');
  let selectedEntry = $state<CatalogEntry | null>(null);
  let oldDeleted = $state(false);
  let newUrl = $state('');
  let isWorking = $state(false);
  let preparingKey = $state<string | null>(null);
  let errorMessage = $state<string | null>(null);

  const filteredEntries = $derived(
    sortCatalogEntriesOldestFirst(
      filterRenewableCatalogEntries(entries, platform).filter((entry) =>
        matchesCatalogEntrySearch(entry, searchQuery),
      ),
    ),
  );

  async function cancelSelection() {
    selectedEntry = null;
    oldDeleted = false;
    newUrl = '';
    errorMessage = null;
    await oncancel?.();
  }

  async function prepareEntry(entry: CatalogEntry) {
    isWorking = true;
    preparingKey = entry.key;
    errorMessage = null;
    try {
      await onprepare(entry);
      selectedEntry = entry;
      oldDeleted = false;
      newUrl = '';
    } catch (error) {
      errorMessage =
        error instanceof Error ? error.message : 'Impossible de préparer le renouvellement.';
    } finally {
      isWorking = false;
      preparingKey = null;
    }
  }

  async function completeRenewal() {
    if (!selectedEntry) return;
    const newId = extractPlatformItemId(newUrl, selectedEntry.platform);
    if (!newId) {
      errorMessage = `URL ${selectedEntry.platform === 'vinted' ? 'Vinted' : 'LeBonCoin'} invalide.`;
      return;
    }
    if (!oldDeleted) {
      errorMessage = "Confirmez la suppression de l'ancien listing avant de valider le nouveau.";
      return;
    }

    isWorking = true;
    errorMessage = null;
    try {
      await oncomplete(selectedEntry, newUrl, newId);
      selectedEntry = null;
      newUrl = '';
      oldDeleted = false;
    } catch (error) {
      errorMessage =
        error instanceof Error ? error.message : 'Impossible de finaliser le renouvellement.';
    } finally {
      isWorking = false;
    }
  }
</script>

<div class="flex flex-col gap-3">
  <div class="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-gray-100 dark:bg-gray-800">
    <button
      type="button"
      onclick={() => (platform = 'vinted')}
      aria-pressed={platform === 'vinted'}
      class="py-2 rounded-xl text-xs font-bold {platform === 'vinted'
        ? 'bg-sky-500 text-white'
        : 'text-gray-600 dark:text-gray-300'}"
    >
      Vinted
    </button>
    <button
      type="button"
      onclick={() => (platform = 'leboncoin')}
      aria-pressed={platform === 'leboncoin'}
      class="py-2 rounded-xl text-xs font-bold {platform === 'leboncoin'
        ? 'bg-orange-500 text-white'
        : 'text-gray-600 dark:text-gray-300'}"
    >
      LeBonCoin
    </button>
  </div>

  <label class="flex flex-col gap-1 text-xs font-semibold">
    Rechercher par titre ou numéro d'annonce
    <input
      type="search"
      bind:value={searchQuery}
      placeholder="Titre ou numéro d'annonce"
      class="w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 px-3 py-2 text-xs text-gray-900 dark:text-gray-100 focus-visible:outline-2 focus-visible:outline-sky-500"
    />
  </label>

  {#if errorMessage}
    <p role="alert" class="text-xs font-semibold text-rose-700 dark:text-rose-300">
      {errorMessage}
    </p>
  {/if}

  {#if filteredEntries.length === 0}
    <p class="p-4 rounded-2xl border border-gray-200 dark:border-gray-700 text-xs text-gray-500">
      {#if searchQuery.trim()}
        Aucune annonce ne correspond à cette recherche.
      {:else}
        Aucune annonce à renouveler pour {platform === 'vinted' ? 'Vinted' : 'LeBonCoin'}.
      {/if}
    </p>
  {:else}
    <div class="flex flex-col gap-2">
      {#each filteredEntries as entry (entry.key)}
        <article
          class="p-3 rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <h3 class="text-sm font-bold truncate">{entry.title}</h3>
              <p class="mt-1 text-[11px] text-gray-500">
                {entry.status} · {entry.price.toFixed(2)} €
              </p>
            </div>
            <a
              href={entry.url}
              target="_blank"
              rel="noopener noreferrer"
              class="p-2 rounded-lg text-gray-400 hover:text-gray-700"
              aria-label="Ouvrir l'annonce"
            >
              <ExternalLink class="size-4" />
            </a>
          </div>
          <button
            type="button"
            onclick={() => prepareEntry(entry)}
            disabled={isWorking || selectedEntry !== null}
            class="mt-3 w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-60"
          >
            <RefreshCw
              class={`inline size-3.5 mr-1 ${preparingKey === entry.key ? 'animate-spin' : ''}`}
            />
            Préparer le renouvellement
          </button>
        </article>
      {/each}
    </div>
  {/if}

  {#if selectedEntry}
    <section
      class="flex flex-col gap-3 p-3 rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30"
    >
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <h3 class="text-sm font-bold">Renouvellement sécurisé</h3>
          <p class="text-[11px] text-gray-600 dark:text-gray-300 truncate">
            {selectedEntry.platform === 'vinted' ? 'Vinted' : 'LeBonCoin'} · {selectedEntry.title} (#{selectedEntry.platformItemId})
          </p>
        </div>
        <button
          type="button"
          onclick={cancelSelection}
          disabled={isWorking}
          class="text-xs font-semibold text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white disabled:opacity-60"
        >
          Annuler
        </button>
      </div>
      <ol class="list-decimal pl-5 text-xs space-y-1">
        <li>Préparez le nouveau formulaire sans le valider.</li>
        <li>Supprimez l'ancien listing après confirmation.</li>
        <li>Renseignez l'URL du nouveau listing puis validez.</li>
      </ol>
      <label class="flex items-start gap-2 text-xs font-semibold">
        <input type="checkbox" bind:checked={oldDeleted} class="mt-0.5" />
        <span><Trash2 class="inline size-3.5 mr-1" />J'ai supprimé l'ancien listing.</span>
      </label>
      <label class="flex flex-col gap-1 text-xs font-semibold">
        URL du nouveau listing
        <input
          type="url"
          bind:value={newUrl}
          class="px-3 py-2 rounded-xl border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900"
          placeholder={selectedEntry.platform === 'vinted'
            ? 'https://www.vinted.fr/items/...'
            : 'https://www.leboncoin.fr/...'}
        />
      </label>
      <button
        type="button"
        onclick={completeRenewal}
        disabled={isWorking}
        class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-60"
      >
        Valider et remapper les références
      </button>
    </section>
  {/if}
</div>
