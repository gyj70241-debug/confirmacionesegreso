import { registerSW } from 'virtual:pwa-register';
import './exportLists';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// Register the PWA service worker with automatic updates
registerSW({
  immediate: true,
  onRegisterError(error) {
    console.warn('PWA service worker registration skipped:', error);
  },
});

function isRunningStandalone(): boolean {
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    nav.standalone === true
  );
}

function detectDeviceKind(): 'ios' | 'android' | 'desktop' {
  const ua = window.navigator.userAgent.toLowerCase();
  const isIPadOS =
    window.navigator.platform === 'MacIntel' &&
    window.navigator.maxTouchPoints > 1;
  if (/iphone|ipad|ipod/.test(ua) || isIPadOS) {
    return 'ios';
  }
  if (/android/.test(ua)) {
    return 'android';
  }
  return 'desktop';
}

function initPWAInstallUI(): void {
  const headerInstallBtn = document.getElementById('btn-install-pwa') as HTMLButtonElement | null;
  const entryInstallBtn = document.getElementById('btn-install-pwa-entry') as HTMLButtonElement | null;
  const installModal = document.getElementById('pwa-install-modal') as HTMLElement | null;
  const installModalClose = document.getElementById('pwa-install-close') as HTMLButtonElement | null;
  const installModalDone = document.getElementById('pwa-install-done') as HTMLButtonElement | null;
  const installModalTitle = document.getElementById('pwa-install-title') as HTMLElement | null;
  const installModalSteps = document.getElementById('pwa-install-steps') as HTMLElement | null;
  const offlineBanner = document.getElementById('pwa-offline-banner') as HTMLElement | null;

  let deferredPrompt: BeforeInstallPromptEvent | null = null;
  let installed = isRunningStandalone();

  function syncInstallButtons(): void {
    const hideButtons = installed || isRunningStandalone();
    if (headerInstallBtn) {
      headerInstallBtn.hidden = hideButtons;
    }
    if (entryInstallBtn) {
      entryInstallBtn.hidden = hideButtons;
    }
    document.body.classList.toggle('is-pwa-standalone', hideButtons);
  }

  function populateInstallGuide(): void {
    if (!installModalTitle || !installModalSteps) return;
    const device = detectDeviceKind();

    while (installModalSteps.firstChild) {
      installModalSteps.removeChild(installModalSteps.firstChild);
    }

    let titleText = 'INSTALAR COMO APLICACIÓN NATIVA';
    let steps: string[] = [];

    if (device === 'ios') {
      titleText = 'INSTALAR EN IPHONE / IPAD (PANTALLA COMPLETA)';
      steps = [
        '1. PULSE EL BOTÓN COMPARTIR EN LA BARRA DE SAFARI.',
        '2. DESLICE HACIA ABAJO Y SELECCIONE "AGREGAR A PANTALLA DE INICIO".',
        '3. PULSE "AGREGAR" Y ABRA EL ÍCONO "ECEME LXXIX" PARA VER EN PANTALLA COMPLETA NATIVA.',
      ];
    } else if (device === 'android') {
      titleText = 'INSTALAR EN ANDROID (PANTALLA COMPLETA)';
      steps = [
        '1. PULSE EL MENÚ DEL NAVEGADOR (⋮) EN LA ESQUINA SUPERIOR DERECHA.',
        '2. SELECCIONE "INSTALAR APLICACIÓN" O "AGREGAR A PANTALLA PRINCIPAL".',
        '3. CONFIRME LA INSTALACIÓN PARA ABRIRLA COMO APP NATIVA EN PANTALLA COMPLETA.',
      ];
    } else {
      titleText = 'INSTALAR EN COMPUTADORA O TABLET';
      steps = [
        '1. SI USA CHROME O EDGE, PULSE EL ÍCONO DE INSTALACIÓN EN LA BARRA DE DIRECCIONES (O MENÚ ⋮ → GUARDAR Y COMPARTIR → INSTALAR).',
        '2. SI ESTÁ EN UNA VISTA EMBEBIDA, ABRA LA APP EN UNA PESTAÑA DIRECTA DEL NAVEGADOR PARA ACTIVAR LA INSTALACIÓN DIRECTA.',
        '3. UNA VEZ INSTALADA, SE ABRIRÁ COMO APLICACIÓN NATIVA INDEPENDIENTE EN PANTALLA COMPLETA.',
      ];
    }

    installModalTitle.textContent = titleText;
    steps.forEach((stepText) => {
      const li = document.createElement('li');
      li.textContent = stepText;
      installModalSteps.appendChild(li);
    });
  }

  function openInstallModal(): void {
    if (!installModal) return;
    populateInstallGuide();
    installModal.hidden = false;
    document.body.classList.add('modal-open');
  }

  function closeInstallModal(): void {
    if (!installModal) return;
    installModal.hidden = true;
    const guestModal = document.getElementById('guest-modal');
    if (!guestModal || guestModal.hidden) {
      document.body.classList.remove('modal-open');
    }
  }

  async function handleInstallClick(): Promise<void> {
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          installed = true;
          deferredPrompt = null;
          syncInstallButtons();
        }
      } catch {
        openInstallModal();
      }
      return;
    }
    openInstallModal();
  }

  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    syncInstallButtons();
  });

  window.addEventListener('appinstalled', () => {
    installed = true;
    deferredPrompt = null;
    closeInstallModal();
    syncInstallButtons();
  });

  const displayModeQuery = window.matchMedia('(display-mode: standalone)');
  if (typeof displayModeQuery.addEventListener === 'function') {
    displayModeQuery.addEventListener('change', () => {
      installed = isRunningStandalone();
      syncInstallButtons();
    });
  }

  if (headerInstallBtn) {
    headerInstallBtn.addEventListener('click', () => {
      void handleInstallClick();
    });
  }

  if (entryInstallBtn) {
    entryInstallBtn.addEventListener('click', () => {
      void handleInstallClick();
    });
  }

  if (installModalClose) {
    installModalClose.addEventListener('click', closeInstallModal);
  }
  if (installModalDone) {
    installModalDone.addEventListener('click', closeInstallModal);
  }
  if (installModal) {
    installModal.addEventListener('click', (event: MouseEvent) => {
      if (event.target === installModal) {
        closeInstallModal();
      }
    });
  }

  document.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && installModal && !installModal.hidden) {
      closeInstallModal();
    }
  });

  // Connectivity status indicator
  function syncOnlineStatus(): void {
    if (!offlineBanner) return;
    offlineBanner.hidden = window.navigator.onLine;
  }

  window.addEventListener('online', syncOnlineStatus);
  window.addEventListener('offline', syncOnlineStatus);

  syncInstallButtons();
  syncOnlineStatus();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPWAInstallUI);
} else {
  initPWAInstallUI();
}
