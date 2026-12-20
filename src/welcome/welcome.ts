import { sendToBackground } from '../lib/messages.ts';
import {
  enableVaultPasscode,
  getSettings,
  getVaultStatus,
  importOtpAuthTxt,
  updateSettings,
} from '../lib/storage.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

try {
  $('welcome-version').textContent = `v${chrome.runtime.getManifest().version}`;
} catch {
  // Fallback
}

let currentStep = 1;

function goToStep(step: number): void {
  currentStep = step;
  document.querySelectorAll<HTMLElement>('.step-panel').forEach((panel) => {
    const s = Number.parseInt(panel.dataset.step || '0', 10);
    panel.classList.toggle('active', s === step);
  });
  document.querySelectorAll<HTMLElement>('.dot').forEach((dot) => {
    const s = Number.parseInt(dot.dataset.stepDot || '0', 10);
    dot.classList.toggle('active', s === step);
    dot.classList.toggle('done', s < step);
  });
}

document.querySelectorAll<HTMLButtonElement>('[data-next]').forEach((btn) => {
  btn.addEventListener('click', () => goToStep(Number.parseInt(btn.dataset.next!, 10)));
});

document.querySelectorAll<HTMLButtonElement>('[data-prev]').forEach((btn) => {
  btn.addEventListener('click', () => goToStep(Number.parseInt(btn.dataset.prev!, 10)));
});

// Step 2: Import .txt drag-and-drop & Camera Scanner
const dropzone = $('dropzone');
const fileInput = $<HTMLInputElement>('welcome-import-file');
const importStatus = $('welcome-import-status');

async function handleTxtImport(text: string): Promise<void> {
  try {
    const summary = await importOtpAuthTxt(text);
    const parts = [`Imported ${summary.imported} account${summary.imported === 1 ? '' : 's'}`];
    if (summary.skippedDuplicates > 0) {
      parts.push(`${summary.skippedDuplicates} duplicate${summary.skippedDuplicates === 1 ? '' : 's'} skipped`);
    }
    if (summary.errors.length > 0) {
      parts.push(`${summary.errors.length} invalid line${summary.errors.length === 1 ? '' : 's'}`);
    }
    importStatus.textContent = parts.join(' · ');
    importStatus.classList.remove('hidden');
  } catch (err) {
    importStatus.textContent = err instanceof Error ? err.message : 'Import failed';
    importStatus.classList.remove('hidden');
  }
}

dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  await handleTxtImport(await file.text());
});

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  fileInput.value = '';
  await handleTxtImport(await file.text());
});

$('welcome-open-camera').addEventListener('click', async () => {
  await sendToBackground({ type: 'OPEN_CAMERA_SCANNER' });
});

// Step 3: Security Mode
const choiceInstant = $('choice-instant');
const choicePasscode = $('choice-passcode');
const passcodeBox = $('welcome-passcode-box');
const recoveryBox = $('w-recovery-box');
const encryptErr = $('w-encrypt-error');

function syncChoiceUI(): void {
  const checked = document.querySelector<HTMLInputElement>('input[name="sec-mode"]:checked')?.value;
  choiceInstant.classList.toggle('selected', checked === 'instant');
  choicePasscode.classList.toggle('selected', checked === 'passcode');
  passcodeBox.classList.toggle('hidden', checked !== 'passcode' || !recoveryBox.classList.contains('hidden'));
}

document.querySelectorAll<HTMLInputElement>('input[name="sec-mode"]').forEach((radio) => {
  radio.addEventListener('change', syncChoiceUI);
});

$('btn-w-encrypt').addEventListener('click', async () => {
  encryptErr.classList.add('hidden');
  const p1 = $<HTMLInputElement>('w-pass-1').value;
  const p2 = $<HTMLInputElement>('w-pass-2').value;
  const genRec = $<HTMLInputElement>('w-gen-recovery').checked;

  if (p1.length < 4) {
    encryptErr.textContent = 'Passcode must be at least 4 characters.';
    encryptErr.classList.remove('hidden');
    return;
  }
  if (p1 !== p2) {
    encryptErr.textContent = 'Passcodes do not match.';
    encryptErr.classList.remove('hidden');
    return;
  }

  try {
    const btn = $<HTMLButtonElement>('btn-w-encrypt');
    btn.disabled = true;
    btn.textContent = 'Encrypting...';
    const { recoveryKey } = await enableVaultPasscode(p1, genRec);
    passcodeBox.classList.add('hidden');
    if (recoveryKey) {
      $('w-recovery-code').textContent = recoveryKey;
      recoveryBox.classList.remove('hidden');
    } else {
      recoveryBox.innerHTML = '<strong>Vault Encrypted!</strong><p class="muted">Your 2FA secrets are now protected with AES-256-GCM.</p>';
      recoveryBox.classList.remove('hidden');
    }
  } catch (err) {
    encryptErr.textContent = err instanceof Error ? err.message : 'Encryption failed';
    encryptErr.classList.remove('hidden');
    const btn = $<HTMLButtonElement>('btn-w-encrypt');
    btn.disabled = false;
    btn.textContent = 'Enable Vault Encryption';
  }
});

$('btn-w-copy-recovery').addEventListener('click', async () => {
  const code = $('w-recovery-code').textContent ?? '';
  await navigator.clipboard.writeText(code);
  $('btn-w-copy-recovery').textContent = 'Copied ✓';
});

// Step 4: Preferences & Finish
async function hydrateDefaults(): Promise<void> {
  const [settings, vault] = await Promise.all([getSettings(), getVaultStatus()]);
  $<HTMLInputElement>('w-autofill').checked = settings.autoFillByDefault;
  $<HTMLInputElement>('w-badge').checked = settings.showInlineBadge;
  $<HTMLInputElement>('w-paste').checked = settings.autoLearnOnPaste;

  if (vault.encrypted) {
    const radio = document.querySelector<HTMLInputElement>('input[name="sec-mode"][value="passcode"]');
    if (radio) radio.checked = true;
    choiceInstant.classList.remove('selected');
    choicePasscode.classList.add('selected');
    passcodeBox.classList.add('hidden');
    recoveryBox.innerHTML =
      '<strong>Vault Encryption is Already Active</strong><p class="muted">Manage passcode or auto-lock timeout anytime in 2fang Settings.</p>';
    recoveryBox.classList.remove('hidden');
  }
}

$('btn-finish-setup').addEventListener('click', async () => {
  await updateSettings({
    autoFillByDefault: $<HTMLInputElement>('w-autofill').checked,
    showInlineBadge: $<HTMLInputElement>('w-badge').checked,
    autoLearnOnPaste: $<HTMLInputElement>('w-paste').checked,
    onboardingCompleted: true,
  });
  window.close();
});

void hydrateDefaults();
goToStep(currentStep);
