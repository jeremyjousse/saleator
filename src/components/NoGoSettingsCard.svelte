<script lang="ts">
  import { onMount } from 'svelte';
  import { ShieldCheck, ShieldOff, Save } from 'lucide-svelte';
  import BentoCard from './BentoCard.svelte';
  import { loadNoGoSettings, saveNoGoSettings, type NoGoSettings } from '../services/nogo-settings';

  let settings = $state<NoGoSettings | null>(null);
  let saved = $state(false);
  let isSaving = $state(false);
  let error = $state('');

  onMount(() => {
    void loadNoGoSettings()
      .then((loaded) => {
        settings = loaded;
      })
      .catch((cause: unknown) => {
        console.error('Saleator NoGo: failed to load settings', cause);
        error = 'Impossible de charger les paramètres Vinted Go.';
      });
  });

  async function toggleEnabled(): Promise<void> {
    if (!settings) return;
    const updated: NoGoSettings = {
      ...$state.snapshot(settings),
      enabled: !settings.enabled,
    };
    try {
      settings = await saveNoGoSettings(updated);
      error = '';
    } catch (cause: unknown) {
      console.error('Saleator NoGo: failed to toggle enabled', cause);
      error = "Impossible d'enregistrer l'état du garde-fou.";
    }
  }

  async function handleSave(): Promise<void> {
    if (!settings || isSaving) return;
    isSaving = true;
    try {
      settings = await saveNoGoSettings($state.snapshot(settings));
      error = '';
      saved = true;
      setTimeout(() => {
        saved = false;
      }, 2000);
    } catch (cause: unknown) {
      console.error('Saleator NoGo: failed to save settings', cause);
      saved = false;
      error = "Impossible d'enregistrer les réglages Vinted Go.";
    } finally {
      isSaving = false;
    }
  }
</script>

<BentoCard
  title="Protection Vinted Go"
  subtitle="Garde-fou annonces & messagerie"
  badge={settings?.enabled ? 'Active' : 'En pause'}
  badgeColor={settings?.enabled ? 'green' : 'gray'}
>
  {#if error}
    <p
      role="alert"
      class="mb-2.5 p-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-[11px] font-semibold"
    >
      {error}
    </p>
  {/if}

  {#if settings}
    <div class="flex flex-col gap-3 text-xs">
      <button
        type="button"
        onclick={toggleEnabled}
        aria-pressed={settings.enabled}
        class="flex items-center justify-between p-2.5 rounded-2xl border transition-colors text-left {settings.enabled
          ? 'bg-emerald-50/80 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-950 dark:text-emerald-100'
          : 'bg-gray-50 dark:bg-gray-800/60 border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300'}"
      >
        <div class="flex items-center gap-2">
          {#if settings.enabled}
            <ShieldCheck class="size-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
          {:else}
            <ShieldOff class="size-4 text-gray-400 flex-shrink-0" />
          {/if}
          <div class="flex flex-col">
            <span class="font-bold">
              {settings.enabled ? 'Contrôles Vinted actifs' : 'Contrôles en pause'}
            </span>
            <span class="text-[11px] opacity-75">
              Vérifie les annonces et détecte Vinted Go en messagerie
            </span>
          </div>
        </div>
        <span
          class="px-2 py-0.5 rounded-full text-[10px] font-bold {settings.enabled
            ? 'bg-emerald-600 text-white'
            : 'bg-gray-300 dark:bg-gray-700 text-gray-700 dark:text-gray-300'}"
        >
          {settings.enabled ? 'ON' : 'OFF'}
        </span>
      </button>

      <div class="flex flex-col gap-1">
        <label for="nogo-required-phrase" class="font-semibold text-gray-700 dark:text-gray-300">
          Phrase obligatoire dans les annonces
        </label>
        <input
          id="nogo-required-phrase"
          type="text"
          maxlength={160}
          bind:value={settings.requiredPhrase}
          class="w-full bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-2 font-medium text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
        />
      </div>

      <div class="flex flex-col gap-1">
        <label for="nogo-refusal-message" class="font-semibold text-gray-700 dark:text-gray-300">
          Message de refus pré-rempli
        </label>
        <textarea
          id="nogo-refusal-message"
          rows={3}
          maxlength={1000}
          bind:value={settings.refusalMessage}
          class="w-full bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-2 font-medium text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
        ></textarea>
      </div>

      <button
        type="button"
        onclick={handleSave}
        disabled={isSaving}
        class="w-full py-2.5 px-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs transition-all active:scale-[0.98] disabled:opacity-60"
      >
        <Save class="size-3.5" />
        {saved ? 'Réglages enregistrés !' : 'Enregistrer les réglages'}
      </button>

      <p class="text-[10px] text-gray-400 dark:text-gray-500 leading-relaxed">
        Aucun message n'est envoyé ni aucune commande annulée automatiquement : chaque action reste
        soumise à votre validation.
      </p>
    </div>
  {/if}
</BentoCard>
