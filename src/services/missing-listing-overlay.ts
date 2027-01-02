import { removeMissingListing } from './catalog-storage';
import type { Platform } from '../types/listing';

export function renderMissingListingPopup(
  root: ShadowRoot,
  options: { platform: Platform; itemId: string; onremoved: () => Promise<void> },
): void {
  const doc = root.ownerDocument;
  const platformName = options.platform === 'vinted' ? 'Vinted' : 'LeBonCoin';
  const style = doc.createElement('style');
  style.textContent = `
    :host { all: initial; }
    section { position: fixed; bottom: 20px; left: 20px; z-index: 2147483645;
      max-width: min(340px, calc(100vw - 64px)); padding: 16px; border-radius: 16px;
      background: #fff7ed; color: #431407; box-shadow: 0 10px 25px #0003;
      font: 14px/1.4 system-ui, sans-serif; }
    button { padding: 10px 14px; border: 0; border-radius: 10px; background: #b91c1c;
      color: white; font: inherit; cursor: pointer; }
    button:focus-visible { outline: 3px solid #0284c7; outline-offset: 3px; }
    button:disabled { opacity: .6; cursor: wait; }
  `;
  const card = doc.createElement('section');
  card.setAttribute('aria-label', `Annonce ${platformName} indisponible`);
  const detail = doc.createElement('p');
  detail.setAttribute('role', 'status');
  detail.textContent =
    options.platform === 'vinted'
      ? 'Cette annonce est introuvable. Retirez-la du catalogue et de l’historique locaux.'
      : 'Cette annonce est désactivée, parfois temporairement. Vous pouvez la retirer des données locales.';
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Supprimer des données locales';
  button.addEventListener('click', () => {
    if (
      !window.confirm(
        `Supprimer cette annonce du catalogue, de l’historique et des liens manuels locaux ? Aucune annonce ne sera supprimée sur ${platformName}.`,
      )
    )
      return;
    button.disabled = true;
    void removeMissingListing(options.platform, options.itemId)
      .then(() => {
        detail.textContent = 'Annonce supprimée des données locales.';
        button.remove();
        return options.onremoved();
      })
      .catch((error: unknown) => {
        console.error(`Saleator: Failed to remove unavailable ${platformName} listing`, error);
        detail.textContent =
          error instanceof Error ? error.message : 'Suppression locale impossible.';
        button.disabled = false;
      });
  });
  card.append(detail, button);
  root.replaceChildren(style, card);
}
