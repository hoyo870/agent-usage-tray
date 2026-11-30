const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const REPO = 'hoyo870/agent-usage-tray';
const INSTALLER = 'AI-Usage-Tray-Setup-x64.exe';
const MAX_BYTES = 512 * 1024 * 1024;
const ASSET_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const runFile = promisify(execFile);

function versionParts(value) {
  const match = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(value);
  return match?.slice(1).map(Number);
}

function isNewer(tag, current) {
  const release = versionParts(tag);
  const installed = versionParts(current);
  if (!release || !installed) return false;
  const firstDifference = release.findIndex((part, index) => part !== installed[index]);
  return firstDifference >= 0 && release[firstDifference] > installed[firstDifference];
}

async function checkForUpdate(current, request = fetch) {
  const response = await request(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AI-Usage-Tray' },
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  const release = await response.json();
  if (release.draft || release.prerelease || !isNewer(release.tag_name, current)) return null;
  const url = `https://github.com/${REPO}/releases/download/${release.tag_name}/${INSTALLER}`;
  const asset = release.assets?.find(asset => asset.name === INSTALLER && asset.browser_download_url === url);
  if (!asset || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.size) ||
      asset.size <= 0 || asset.size > MAX_BYTES || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest ?? '')) {
    throw new Error('Release installer or SHA-256 is unavailable');
  }
  return { tag: release.tag_name, url, bytes: asset.size, sha256: asset.digest.slice(7).toLowerCase(),
    release: `https://github.com/${REPO}/releases/tag/${release.tag_name}` };
}

async function fetchInstaller(url, request) {
  const signal = AbortSignal.timeout(300_000);
  for (let redirects = 0; redirects <= 4; redirects++) {
    const address = new URL(url);
    if (address.protocol !== 'https:' || !ASSET_HOSTS.has(address.host) || address.username || address.password) {
      throw new Error('Unexpected installer address');
    }
    const response = await request(address, { redirect: 'manual', signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('Installer redirect is missing its destination');
      url = new URL(location, address).href;
      continue;
    }
    if (!response.ok || !response.body) throw new Error(`Installer returned HTTP ${response.status}`);
    return response.body;
  }
  throw new Error('Too many installer redirects');
}

async function downloadUpdate(update, cache, request = fetch) {
  await fs.mkdir(cache, { recursive: true });
  const installer = path.join(cache, INSTALLER);
  const partial = path.join(cache, `${INSTALLER}.partial`);
  try {
    const body = await fetchInstaller(update.url, request);
    const sha256 = createHash('sha256');
    let bytes = 0;
    const file = await fs.open(partial, 'w', 0o600);
    try {
      for await (const chunk of body) {
        bytes += chunk.length;
        if (bytes > update.bytes) throw new Error('Installer is larger than expected');
        sha256.update(chunk);
        await file.writeFile(chunk);
      }
    } finally {
      await file.close();
    }
    if (bytes !== update.bytes || sha256.digest('hex') !== update.sha256) {
      throw new Error('Installer SHA-256 or size does not match');
    }
    await fs.rename(partial, installer);
    return installer;
  } finally {
    await fs.rm(partial, { force: true }).catch(() => {});
  }
}

async function verifyInstaller(installer, tag, signer = '', run = runFile) {
  const requireSignature = Boolean(signer);
  if (requireSignature && !/^[a-f0-9]{64}$/.test(signer)) return false;
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const signatureCheck = requireSignature ? `
    $signature = Get-AuthenticodeSignature -LiteralPath $item.FullName
    if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate) { exit 3 }
    $digest = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($signature.SignerCertificate.RawData)).Replace('-', '')` : `
    $digest = ''`;
  const command = `
    $ErrorActionPreference = 'Stop'
    $item = Get-Item -LiteralPath $env:AI_USAGE_TRAY_INSTALLER
    ${signatureCheck}
    $version = $item.VersionInfo
    $output = [pscustomobject]@{ Signer = $digest; Version = $version.ProductVersion; Product = $version.ProductName }
    $output | ConvertTo-Json -Compress`;
  try {
    const { stdout } = await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
      env: { ...process.env, AI_USAGE_TRAY_INSTALLER: installer }, windowsHide: true, timeout: 25_000,
    });
    const result = JSON.parse(stdout);
    const metadataValid = result.Product === 'AI Usage Tray' && result.Version === tag.replace(/^v/, '');
    return metadataValid && (!requireSignature || result.Signer?.toLowerCase() === signer);
  } catch {
    return false;
  }
}

module.exports = { checkForUpdate, downloadUpdate, verifyInstaller };
