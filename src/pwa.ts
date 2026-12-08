import { registerSW } from 'virtual:pwa-register';
import './exportLists';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
}

type PlatformKind = 'tvbox' | 'android' | 'ios' | 'desktop';

declare const __APP_BUILD_VERSION__: string;

const TV_MODE_STORAGE_KEY = 'eceme_tv_box_mode_v1';
const RELOAD_GUARD_KEY = 'eceme_pwa_reloaded_version_v1';
const CLIENT_BUILD_VERSION =
  typeof __APP_BUILD_VERSION__ === 'string' && __APP_BUILD_VERSION__.trim()
    ? __APP_BUILD_VERSION__.trim()
    : 'dev';

let swRegistrationRef: ServiceWorkerRegistration | null = null;
let reloadTriggered = false;

async function purgeCachesAndReload(reasonVersion?: string): Promise<void> {
  if (reloadTriggered) return;
  reloadTriggered = true;

  if (reasonVersion) {
    try {
      window.sessionStorage.setItem(RELOAD_GUARD_KEY, reasonVersion);
    } catch {
      // Ignore storage access restrictions
    }
  }

  try {
    if ('caches' in window) {
      const cacheKeys = await window.caches.keys();
      await Promise.all(cacheKeys.map((key) => window.caches.delete(key)));
    }
  } catch {
    // Ignore cache API errors
  }

  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        regs.map(async (reg) => {
          try {
            await reg.update();
          } catch {
            // Ignore individual update errors
          }
          if (reasonVersion === 'manual') {
            try {
              await reg.unregister();
            } catch {
              // Ignore unregister errors
            }
          }
        })
      );
    }
  } catch {
    // Ignore SW API errors
  }

  window.location.reload();
}

async function checkServerVersionUpdate(): Promise<void> {
  if (!window.navigator.onLine || reloadTriggered) return;
  try {
    const res = await fetch('/api/version?t=' + Date.now(), {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) return;
    const data = (await res.json()) as { version?: string };
    const serverVersion =
      data && typeof data.version === 'string' ? data.version.trim() : '';
    if (!serverVersion || serverVersion === CLIENT_BUILD_VERSION) {
      return;
    }
    let alreadyReloadedFor = '';
    try {
      alreadyReloadedFor = window.sessionStorage.getItem(RELOAD_GUARD_KEY) || '';
    } catch {
      alreadyReloadedFor = '';
    }
    if (alreadyReloadedFor === serverVersion) {
      return;
    }
    await purgeCachesAndReload(serverVersion);
  } catch {
    // Offline or transient network error — retry on next check
  }
}

function triggerSWUpdateCheck(): void {
  if (swRegistrationRef) {
    swRegistrationRef.update().catch(() => {});
  }
  void checkServerVersionUpdate();
}

// Register the PWA service worker with immediate auto-update across installed devices
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    void updateSW(true);
  },
  onRegisteredSW(_swUrl, registration) {
    swRegistrationRef = registration ?? null;
    if (registration) {
      registration.update().catch(() => {});
    }
  },
  onRegisterError(error) {
    console.warn('PWA service worker registration skipped:', error);
  },
});

if ('serviceWorker' in navigator) {
  let hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (!reloadTriggered) {
      reloadTriggered = true;
      window.location.reload();
    }
  });
}

window.addEventListener('online', triggerSWUpdateCheck);
window.addEventListener('focus', triggerSWUpdateCheck);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    triggerSWUpdateCheck();
  }
});
window.setInterval(triggerSWUpdateCheck, 60 * 1000);
void checkServerVersionUpdate();

function isRunningStandalone(): boolean {
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    nav.standalone === true
  );
}

function isTVBoxUserAgent(): boolean {
  const ua = window.navigator.userAgent.toLowerCase();
  const tvRegex =
    /android tv|googletv|smart-?tv|smarttv|aft[a-z0-9]|fire\s?tv|crkey|mibox|mitv|bravia|tizen|web0s|netcast|tv\s?bro|browsehere|h96|tx3|tx6|mxq|x96|t95|beelink|mecool|nvidia\s?shield|nexus\s?player|leanback|kodi|viera|philipstv|hisense/;
  if (tvRegex.test(ua)) {
    return true;
  }
  // Many AOSP Android TV Boxes report generic Android without "Mobile" on 720p/1080p TVs with no fine mouse
  const isAndroidNonMobile = /android/.test(ua) && !/mobile/.test(ua);
  const largeLandscape =
    window.screen.width >= 960 && window.screen.width > window.screen.height;
  const noHover = window.matchMedia('(hover: none)').matches;
  return isAndroidNonMobile && largeLandscape && noHover && window.navigator.maxTouchPoints === 0;
}

function detectDeviceKind(): PlatformKind {
  const params = new URLSearchParams(window.location.search);
  if (params.get('tv') === '1' || isTVBoxUserAgent()) {
    return 'tvbox';
  }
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

function getPreferredTvModeInitial(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (params.get('tv') === '1') {
    return true;
  }
  if (params.get('tv') === '0') {
    return false;
  }
  try {
    const saved = window.localStorage.getItem(TV_MODE_STORAGE_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {
    // Ignore storage access restrictions
  }
  return isTVBoxUserAgent();
}

function saveTvModePreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(TV_MODE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage access restrictions
  }
}

function getTvShareUrl(view?: 'salon-croquis' | 'board'): string {
  try {
    const url = new URL(window.location.href);
    url.hash = '';
    url.search = '';
    url.searchParams.set('tv', '1');
    if (view) {
      url.searchParams.set('vista', view);
    }
    return url.toString();
  } catch {
    return window.location.origin + '/?tv=1' + (view ? '&vista=' + view : '');
  }
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// =====================================================================
// SCREEN WAKE LOCK & SPATIAL D-PAD REMOTE NAVIGATION FOR TV BOX
// =====================================================================
let tvModeActive = false;
let wakeLockSentinel: WakeLockSentinelLike | null = null;

async function acquireWakeLock(): Promise<void> {
  if (!tvModeActive || document.hidden) return;
  const nav = navigator as Navigator & {
    wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
  };
  if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') return;
  try {
    if (wakeLockSentinel && !wakeLockSentinel.released) return;
    wakeLockSentinel = await nav.wakeLock.request('screen');
  } catch {
    // Wake Lock may require a user gesture or be unsupported on older AOSP
  }
}

async function releaseWakeLock(): Promise<void> {
  if (!wakeLockSentinel) return;
  try {
    await wakeLockSentinel.release();
  } catch {
    // Ignore release errors
  }
  wakeLockSentinel = null;
}

function isDialogOpen(el: HTMLElement | null): boolean {
  if (!el || el.hidden) return false;
  if (el.id === 'pwa-install-modal') return true;
  return el.classList.contains('is-open');
}

function getActiveFocusRoot(): HTMLElement {
  const modalIds = ['pwa-install-modal', 'edit-guest-modal', 'attendance-modal'];
  for (const id of modalIds) {
    const el = document.getElementById(id);
    if (isDialogOpen(el) && el) {
      return el;
    }
  }
  const croquisFs = document.getElementById('salon-subview-croquis');
  if (
    croquisFs &&
    !croquisFs.hidden &&
    croquisFs.classList.contains('is-croquis-fullscreen')
  ) {
    return croquisFs;
  }
  if (document.body.classList.contains('auth-locked')) {
    const gate = document.getElementById('auth-gate');
    if (gate) return gate;
  }
  return document.body;
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const selector = [
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');

  const nodes = Array.from(root.querySelectorAll<HTMLElement>(selector));
  return nodes.filter((el) => {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 2 && rect.height > 2;
  });
}

function moveSpatialFocus(direction: 'up' | 'down' | 'left' | 'right'): boolean {
  const root = getActiveFocusRoot();
  const candidates = getFocusableElements(root);
  if (candidates.length === 0) return false;

  const active = document.activeElement as HTMLElement | null;
  if (!active || !root.contains(active) || !candidates.includes(active)) {
    const first = candidates[0];
    first.focus({ preventScroll: false });
    first.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    return true;
  }

  const from = active.getBoundingClientRect();
  const fromCx = from.left + from.width / 2;
  const fromCy = from.top + from.height / 2;

  let bestEl: HTMLElement | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const el of candidates) {
    if (el === active) continue;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const dx = cx - fromCx;
    const dy = cy - fromCy;

    let primary = 0;
    let secondary = 0;

    if (direction === 'right') {
      if (dx <= 6) continue;
      primary = dx;
      secondary = Math.abs(dy);
    } else if (direction === 'left') {
      if (dx >= -6) continue;
      primary = -dx;
      secondary = Math.abs(dy);
    } else if (direction === 'down') {
      if (dy <= 6) continue;
      primary = dy;
      secondary = Math.abs(dx);
    } else {
      if (dy >= -6) continue;
      primary = -dy;
      secondary = Math.abs(dx);
    }

    // Weight secondary axis higher to prefer elements aligned in the same row/column
    const score = primary + secondary * 2.4;
    if (score < bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }

  if (bestEl) {
    bestEl.focus({ preventScroll: false });
    bestEl.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    return true;
  }
  return false;
}

function initTVRemoteControl(): void {
  document.addEventListener('keydown', (event: KeyboardEvent) => {
    if (!tvModeActive) return;

    const target = event.target as HTMLElement | null;
    const tag = target ? target.tagName.toUpperCase() : '';
    const isTextInput =
      tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable;
    const isSelect = tag === 'SELECT';

    // Handle Android TV Back / Return keys
    const keyCode = event.keyCode || event.which;
    const isBackKey =
      event.key === 'GoBack' ||
      event.key === 'BrowserBack' ||
      keyCode === 4 ||
      keyCode === 10009 ||
      (event.key === 'Backspace' && !isTextInput);

    if (isBackKey) {
      const installModal = document.getElementById('pwa-install-modal');
      if (installModal && !installModal.hidden) {
        event.preventDefault();
        document.getElementById('pwa-install-close')?.click();
        return;
      }
      const editModal = document.getElementById('edit-guest-modal');
      if (isDialogOpen(editModal)) {
        event.preventDefault();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        return;
      }
      const attendanceModal = document.getElementById('attendance-modal');
      if (isDialogOpen(attendanceModal)) {
        event.preventDefault();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        return;
      }
      const croquisFs = document.getElementById('salon-subview-croquis');
      if (
        croquisFs &&
        !croquisFs.hidden &&
        croquisFs.classList.contains('is-croquis-fullscreen')
      ) {
        event.preventDefault();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        return;
      }
      return;
    }

    // Spatial D-Pad navigation (Arrow keys)
    if (
      event.key === 'ArrowUp' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight'
    ) {
      if (isTextInput || isSelect) {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          return;
        }
        if (isSelect) {
          return;
        }
      }
      const dir =
        event.key === 'ArrowUp'
          ? 'up'
          : event.key === 'ArrowDown'
            ? 'down'
            : event.key === 'ArrowLeft'
              ? 'left'
              : 'right';
      const moved = moveSpatialFocus(dir);
      if (moved) {
        event.preventDefault();
      }
      return;
    }

    // Android TV Center / OK / Select button (keyCode 23 or 'Select')
    if (event.key === 'Select' || keyCode === 23) {
      const active = document.activeElement as HTMLElement | null;
      if (active && typeof active.click === 'function' && active !== document.body) {
        event.preventDefault();
        active.click();
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && tvModeActive) {
      void acquireWakeLock();
    }
  });

  // Re-acquire wake lock on first interaction if blocked before gesture
  document.addEventListener(
    'click',
    () => {
      if (tvModeActive) {
        void acquireWakeLock();
      }
    },
    { passive: true }
  );
}

function initPWAInstallUI(): void {
  const headerInstallBtn = document.getElementById('btn-install-pwa') as HTMLButtonElement | null;
  const entryInstallBtn = document.getElementById('btn-install-pwa-entry') as HTMLButtonElement | null;
  const headerTvBtn = document.getElementById('btn-tv-box-header') as HTMLButtonElement | null;
  const entryTvBtn = document.getElementById('btn-tv-box-entry') as HTMLButtonElement | null;
  const installModal = document.getElementById('pwa-install-modal') as HTMLElement | null;
  const installModalClose = document.getElementById('pwa-install-close') as HTMLButtonElement | null;
  const installModalDone = document.getElementById('pwa-install-done') as HTMLButtonElement | null;
  const installModalTitle = document.getElementById('pwa-install-title') as HTMLElement | null;
  const installModalSteps = document.getElementById('pwa-install-steps') as HTMLElement | null;
  const installPlatformTabs = document.getElementById('pwa-platform-tabs') as HTMLElement | null;
  const installTvTools = document.getElementById('pwa-tv-tools') as HTMLElement | null;
  const installDirectBtn = document.getElementById('pwa-install-direct-btn') as HTMLButtonElement | null;
  const offlineBanner = document.getElementById('pwa-offline-banner') as HTMLElement | null;

  let deferredPrompt: BeforeInstallPromptEvent | null = null;
  let installed = isRunningStandalone();
  let activeGuidePlatform: PlatformKind = detectDeviceKind();

  function setTvMode(enabled: boolean, persist = true): void {
    tvModeActive = enabled;
    document.body.classList.toggle('tv-box-mode', enabled);
    if (persist) {
      saveTvModePreference(enabled);
    }
    if (enabled) {
      void acquireWakeLock();
      // Auto-focus entry button when on splash screen so OK enters right away
      if (document.body.classList.contains('auth-locked')) {
        const enterBtn = document.getElementById('btn-enter-app');
        if (enterBtn) {
          requestAnimationFrame(() => enterBtn.focus());
        }
      }
    } else {
      void releaseWakeLock();
    }
    syncTvButtons();
    if (installModal && !installModal.hidden) {
      populateInstallGuide(activeGuidePlatform);
    }
  }

  function syncTvButtons(): void {
    const label = tvModeActive ? 'TV BOX ✓' : 'TV BOX';
    [headerTvBtn, entryTvBtn].forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle('is-tv-active', tvModeActive);
      const span = btn.querySelector('span');
      if (span) {
        span.textContent = label;
      }
    });
  }

  function syncInstallButtons(): void {
    const hideButtons = installed || isRunningStandalone();
    if (headerInstallBtn) {
      headerInstallBtn.hidden = hideButtons;
    }
    if (entryInstallBtn) {
      entryInstallBtn.hidden = hideButtons;
    }
    if (installDirectBtn) {
      installDirectBtn.hidden = !deferredPrompt || hideButtons;
    }
    document.body.classList.toggle('is-pwa-standalone', hideButtons);
  }

  function renderTvToolsBlock(): void {
    if (!installTvTools) return;
    while (installTvTools.firstChild) {
      installTvTools.removeChild(installTvTools.firstChild);
    }

    if (activeGuidePlatform !== 'tvbox') {
      installTvTools.hidden = true;
      return;
    }
    installTvTools.hidden = false;

    const tvUrl = getTvShareUrl('board');
    const croquisTvUrl = getTvShareUrl('salon-croquis');

    const urlLabel = document.createElement('div');
    urlLabel.className = 'pwa-tv-url-label';
    urlLabel.textContent = 'ENLACE DIRECTO OPTIMIZADO PARA TV BOX (CON CONTROL REMOTO):';
    installTvTools.appendChild(urlLabel);

    const urlBox = document.createElement('div');
    urlBox.className = 'pwa-tv-url-box';
    urlBox.textContent = tvUrl;
    installTvTools.appendChild(urlBox);

    const copyRow = document.createElement('div');
    copyRow.className = 'pwa-tv-btn-row';

    const copyAppBtn = document.createElement('button');
    copyAppBtn.type = 'button';
    copyAppBtn.className = 'pwa-tv-action-btn';
    copyAppBtn.textContent = 'COPIAR ENLACE TV BOX';
    copyAppBtn.addEventListener('click', () => {
      void copyTextSafe(tvUrl).then((ok) => {
        copyAppBtn.textContent = ok ? '✓ ENLACE COPIADO' : 'NO SE PUDO COPIAR';
        setTimeout(() => {
          copyAppBtn.textContent = 'COPIAR ENLACE TV BOX';
        }, 2200);
      });
    });

    const copyCroquisBtn = document.createElement('button');
    copyCroquisBtn.type = 'button';
    copyCroquisBtn.className = 'pwa-tv-action-btn is-emerald';
    copyCroquisBtn.textContent = 'COPIAR ENLACE CROQUIS TV';
    copyCroquisBtn.title = 'ABRE EL PLANO DE GALA DEL SALÓN DORADO DIRECTAMENTE EN PANTALLA COMPLETA';
    copyCroquisBtn.addEventListener('click', () => {
      void copyTextSafe(croquisTvUrl).then((ok) => {
        copyCroquisBtn.textContent = ok ? '✓ ENLACE CROQUIS COPIADO' : 'NO SE PUDO COPIAR';
        setTimeout(() => {
          copyCroquisBtn.textContent = 'COPIAR ENLACE CROQUIS TV';
        }, 2200);
      });
    });

    copyRow.appendChild(copyAppBtn);
    copyRow.appendChild(copyCroquisBtn);
    installTvTools.appendChild(copyRow);

    const toggleTvModeBtn = document.createElement('button');
    toggleTvModeBtn.type = 'button';
    toggleTvModeBtn.className =
      'pwa-tv-mode-toggle' + (tvModeActive ? ' is-active' : '');
    toggleTvModeBtn.textContent = tvModeActive
      ? '✓ MODO TV BOX ACTIVO (CONTROL REMOTO + PANTALLA SIEMPRE ENCENDIDA) — DESACTIVAR'
      : 'ACTIVAR MODO TV BOX AHORA (CONTROL REMOTO + PANTALLA ACTIVA)';
    toggleTvModeBtn.addEventListener('click', () => {
      setTvMode(!tvModeActive, true);
    });
    installTvTools.appendChild(toggleTvModeBtn);
  }

  function renderPlatformTabs(): void {
    if (!installPlatformTabs) return;
    while (installPlatformTabs.firstChild) {
      installPlatformTabs.removeChild(installPlatformTabs.firstChild);
    }

    const tabs: Array<{ id: PlatformKind; label: string }> = [
      { id: 'tvbox', label: 'TV BOX / ANDROID TV' },
      { id: 'android', label: 'ANDROID' },
      { id: 'ios', label: 'IPHONE / IPAD' },
      { id: 'desktop', label: 'PC / LAPTOP' },
    ];

    tabs.forEach((tab) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'pwa-platform-tab' + (activeGuidePlatform === tab.id ? ' is-active' : '');
      btn.textContent = tab.label;
      btn.addEventListener('click', () => {
        activeGuidePlatform = tab.id;
        populateInstallGuide(tab.id);
      });
      installPlatformTabs.appendChild(btn);
    });
  }

  function populateInstallGuide(platform?: PlatformKind): void {
    if (!installModalTitle || !installModalSteps) return;
    if (platform) {
      activeGuidePlatform = platform;
    }

    renderPlatformTabs();
    renderTvToolsBlock();

    while (installModalSteps.firstChild) {
      installModalSteps.removeChild(installModalSteps.firstChild);
    }

    let titleText = 'INSTALAR COMO APLICACIÓN NATIVA';
    let steps: string[] = [];

    if (activeGuidePlatform === 'tvbox') {
      titleText = 'INSTALAR EN TV BOX / ANDROID TV';
      steps = [
        '1. EN TV BOX CON CHROME, EDGE O KIWI: ABRA EL ENLACE EN EL NAVEGADOR, PULSE "INSTALAR APP" (O MENÚ ⋮ → "INSTALAR APLICACIÓN" / "AÑADIR A PANTALLA PRINCIPAL") PARA CREAR EL ÍCONO EN EL MENÚ DE SU TV BOX.',
        '2. EN ANDROID TV / GOOGLE TV CON TV BRO, BROWSEHERE O DOWNLOADER: INGRESE EL ENLACE CON "?tv=1" (O "?tv=1&vista=salon-croquis" PARA ABRIR DIRECTO AL PLANO DE GALA) Y GUÁRDELO COMO ACCESO DIRECTO EN LA PANTALLA DE INICIO.',
        '3. CONTROL REMOTO LISTO: CON EL "MODO TV BOX" ACTIVO USE LAS FLECHAS (↑ ↓ ← →) PARA MOVERSE ENTRE INVITADOS Y MESAS, "OK" PARA SELECCIONAR Y "VOLVER" PARA CERRAR. LA PANTALLA PERMANECE SIEMPRE ENCENDIDA.',
        '4. SI SU TV BOX REQUIERE ARCHIVO .APK: PUEDE EMPAQUETAR ESTA URL PUBLICADA COMO APK INSTALABLE (WEBAPK / TWA) DESDE PWABUILDER SIN MODIFICAR CÓDIGO; EL MANIFIESTO E ÍCONOS YA ESTÁN PREPARADOS PARA TV.',
      ];
    } else if (activeGuidePlatform === 'ios') {
      titleText = 'INSTALAR EN IPHONE / IPAD (PANTALLA COMPLETA)';
      steps = [
        '1. PULSE EL BOTÓN COMPARTIR EN LA BARRA DE SAFARI.',
        '2. DESLICE HACIA ABAJO Y SELECCIONE "AGREGAR A PANTALLA DE INICIO".',
        '3. PULSE "AGREGAR" Y ABRA EL ÍCONO "ECEME LXXIX" PARA VER EN PANTALLA COMPLETA NATIVA.',
      ];
    } else if (activeGuidePlatform === 'android') {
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

    if (installDirectBtn) {
      installDirectBtn.hidden = !deferredPrompt || installed || isRunningStandalone();
    }
  }

  function openInstallModal(preferredPlatform?: PlatformKind): void {
    if (!installModal) return;
    populateInstallGuide(preferredPlatform ?? detectDeviceKind());
    installModal.hidden = false;
    document.body.classList.add('modal-open');
    if (tvModeActive) {
      requestAnimationFrame(() => {
        const focusTarget =
          installDirectBtn && !installDirectBtn.hidden
            ? installDirectBtn
            : installModalDone;
        focusTarget?.focus();
      });
    }
  }

  function closeInstallModal(): void {
    if (!installModal) return;
    installModal.hidden = true;
    const attendanceModal = document.getElementById('attendance-modal');
    const editModal = document.getElementById('edit-guest-modal');
    if (!isDialogOpen(attendanceModal) && !isDialogOpen(editModal)) {
      document.body.classList.remove('modal-open');
    }
  }

  async function triggerNativeInstall(): Promise<boolean> {
    if (!deferredPrompt) return false;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        installed = true;
        deferredPrompt = null;
        closeInstallModal();
        syncInstallButtons();
        return true;
      }
    } catch {
      // Fallback to modal guide
    }
    return false;
  }

  async function handleInstallClick(): Promise<void> {
    if (deferredPrompt) {
      const accepted = await triggerNativeInstall();
      if (accepted) return;
    }
    openInstallModal(detectDeviceKind());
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

  if (headerTvBtn) {
    headerTvBtn.addEventListener('click', () => {
      openInstallModal('tvbox');
    });
  }

  if (entryTvBtn) {
    entryTvBtn.addEventListener('click', () => {
      openInstallModal('tvbox');
    });
  }

  if (installDirectBtn) {
    installDirectBtn.addEventListener('click', () => {
      void triggerNativeInstall();
    });
  }

  const forceUpdateButtons = [
    document.getElementById('btn-refresh-pwa-header'),
    document.getElementById('pwa-force-update-btn'),
  ];
  forceUpdateButtons.forEach((btn) => {
    if (!btn) return;
    btn.addEventListener('click', () => {
      btn.setAttribute('disabled', 'true');
      const span = btn.querySelector('span');
      if (span) {
        span.textContent = 'ACTUALIZANDO...';
      } else {
        btn.textContent = 'ACTUALIZANDO...';
      }
      void purgeCachesAndReload('manual');
    });
  });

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

  initTVRemoteControl();
  setTvMode(getPreferredTvModeInitial(), false);
  syncInstallButtons();
  syncOnlineStatus();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPWAInstallUI);
} else {
  initPWAInstallUI();
}
