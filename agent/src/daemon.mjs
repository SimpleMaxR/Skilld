import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ACTION_STATUS, DEFAULT_ADAPTERS } from '../../shared/src/index.mjs';
import { applyAction } from './applier.mjs';
import { createVaultClient } from './client.mjs';
import { expandHomePath, loadState, resolveVaultHome } from './config.mjs';
import { scanDeviceSkills } from './scanner.mjs';

const execFileAsync = promisify(execFile);

function buildWireReport({ config, scanResult }) {
  const scannedSkills = scanResult.scannedSkills.map((item) => {
    const needsFiles =
      item.actualHash !== null && (!item.baseHash || item.actualHash !== item.baseHash);
    return {
      agentId: item.agentId,
      skillName: item.skillName,
      actualHash: item.actualHash,
      baseHash: item.baseHash,
      vaultSkillId: item.vaultSkillId,
      meta: item.meta,
      ...(needsFiles ? { files: item.files } : {}),
    };
  });

  return {
    device: {
      id: config.deviceId,
      name: config.deviceName,
      os: os.platform(),
      arch: os.arch(),
      hostname: os.hostname(),
    },
    detectedAgents: scanResult.detectedAgents,
    scannedSkills,
  };
}

export async function runSyncCycle({
  config,
  vaultHome = resolveVaultHome(),
  homeDir = os.homedir(),
  logger = console,
}) {
  const client = createVaultClient({ serverUrl: config.serverUrl, token: config.token });
  const state = await loadState(vaultHome);

  const initialScan = await scanDeviceSkills({ config, state, homeDir });
  const reportRes = await client.reportDevice(buildWireReport({ config, scanResult: initialScan }));

  const { actions = [] } = await client.claimActions(config.deviceId);
  let actionsApplied = 0;
  let actionsFailed = 0;

  for (const action of actions) {
    try {
      await applyAction({ action, config, vaultHome, homeDir });
      await client.completeAction(action.id, { status: ACTION_STATUS.COMPLETED });
      actionsApplied += 1;
      logger.log?.(`[skilld] Applied ${action.type} for ${action.agentId}/${action.skillName}`);
    } catch (err) {
      actionsFailed += 1;
      logger.error?.(
        `[skilld] Failed ${action.type} for ${action.agentId}/${action.skillName}: ${err.message}`
      );
      await client
        .completeAction(action.id, {
          status: ACTION_STATUS.FAILED,
          errorMessage: err.message,
        })
        .catch(() => {});
    }
  }

  // Immediately re-scan and report after applying actions so the UI reflects updated state right away
  if (actionsApplied > 0) {
    const updatedState = await loadState(vaultHome);
    const followUpScan = await scanDeviceSkills({ config, state: updatedState, homeDir });
    await client.reportDevice(buildWireReport({ config, scanResult: followUpScan }));
  }

  return {
    scannedCount: initialScan.scannedSkills.length,
    reportedPending: reportRes.pendingCount ?? 0,
    actionsClaimed: actions.length,
    actionsApplied,
    actionsFailed,
  };
}

export function startDaemon({
  config,
  vaultHome = resolveVaultHome(),
  homeDir = os.homedir(),
  logger = console,
}) {
  const intervalMs = Math.max(2000, Number(config.pollIntervalSec || 10) * 1000);
  let running = false;
  let stopped = false;
  let debounceTimer = null;
  const watchers = [];

  const triggerSync = async (reason = 'poll') => {
    if (stopped || running) return;
    running = true;
    try {
      const res = await runSyncCycle({ config, vaultHome, homeDir, logger });
      if (res.actionsClaimed > 0 || reason === 'startup') {
        logger.log?.(
          `[skilld] Sync (${reason}): scanned=${res.scannedCount}, applied=${res.actionsApplied}, failed=${res.actionsFailed}`
        );
      }
    } catch (err) {
      logger.error?.(`[skilld] Sync error (${reason}): ${err.message}`);
    } finally {
      running = false;
    }
  };

  // Watch existing skills directories for near-instant drift detection
  const adapters = config.adapters || DEFAULT_ADAPTERS;
  for (const adapter of adapters) {
    const resolvedDir = expandHomePath(adapter.skillsDir, homeDir);
    if (!fs.existsSync(resolvedDir)) continue;
    try {
      const watcher = fs.watch(resolvedDir, { recursive: false }, () => {
        if (stopped) return;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => triggerSync('watch'), 600);
      });
      watchers.push(watcher);
    } catch {
      // fs.watch may be unsupported on some network filesystems; polling still works
    }
  }

  triggerSync('startup');
  const timer = setInterval(() => triggerSync('poll'), intervalMs);

  function stop() {
    stopped = true;
    clearInterval(timer);
    clearTimeout(debounceTimer);
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
  }

  return { stop, triggerSync };
}

function expandUserPath(inputPath) {
  if (!inputPath) return inputPath;
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return path.resolve(inputPath);
}

export function generateServiceConfig({
  platform = os.platform(),
  nodePath = process.execPath,
  binPath,
  vaultHome = resolveVaultHome(),
}) {
  const resolvedBin = path.resolve(binPath);
  if (platform === 'darwin') {
    const logDir = path.join(vaultHome, 'logs');
    const targetPath = path.join(os.homedir(), 'Library/LaunchAgents/dev.skilld.agent.plist');
    return {
      kind: 'launchd',
      label: 'dev.skilld.agent',
      targetPath,
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.skilld.agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodePath}</string>
    <string>${resolvedBin}</string>
    <string>daemon</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>SKILLD_HOME</key>
    <string>${vaultHome}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${logDir}/agent.out.log</string>
  <key>StandardErrorPath</key>
  <string>${logDir}/agent.err.log</string>
</dict>
</plist>
`,
      installHint: `mkdir -p "${logDir}" && launchctl bootstrap gui/$(id -u) "${targetPath}"`,
    };
  }

  const targetPath = path.join(os.homedir(), '.config/systemd/user/skilld-agent.service');
  return {
    kind: 'systemd',
    label: 'skilld-agent.service',
    targetPath,
    content: `[Unit]
Description=Skilld Agent Sync Daemon (desktop, no container)
After=network-online.target

[Service]
Type=simple
UMask=0077
Environment=SKILLD_HOME=${vaultHome}
ExecStart=${nodePath} ${resolvedBin} daemon
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`,
    installHint:
      `mkdir -p "${path.dirname(targetPath)}" && systemctl --user daemon-reload && systemctl --user enable --now skilld-agent.service`,
  };
}

export async function installAgentService({
  platform = os.platform(),
  nodePath = process.execPath,
  binPath,
  vaultHome = resolveVaultHome(),
}) {
  const svc = generateServiceConfig({ platform, nodePath, binPath, vaultHome });
  const targetPath = expandUserPath(svc.targetPath);
  await fsPromises.mkdir(path.dirname(targetPath), { recursive: true });
  await fsPromises.mkdir(path.join(vaultHome, 'logs'), { recursive: true });
  await fsPromises.writeFile(targetPath, svc.content, 'utf8');

  if (svc.kind === 'launchd') {
    const domain = `gui/${process.getuid?.() ?? os.userInfo().uid}`;
    try {
      await execFileAsync('launchctl', ['bootout', `${domain}/${svc.label}`]);
    } catch {
      // not loaded yet
    }
    await execFileAsync('launchctl', ['bootstrap', domain, targetPath]);
    try {
      await execFileAsync('launchctl', ['enable', `${domain}/${svc.label}`]);
    } catch {
      // older launchctl
    }
    try {
      await execFileAsync('launchctl', ['kickstart', '-k', `${domain}/${svc.label}`]);
    } catch {
      await execFileAsync('launchctl', ['load', '-w', targetPath]);
    }
  } else {
    await execFileAsync('systemctl', ['--user', 'daemon-reload']);
    await execFileAsync('systemctl', ['--user', 'enable', '--now', 'skilld-agent.service']);
  }

  return { ...svc, targetPath };
}

export async function uninstallAgentService({
  platform = os.platform(),
  vaultHome = resolveVaultHome(),
}) {
  const svc = generateServiceConfig({ platform, binPath: process.argv[1], vaultHome });
  const targetPath = expandUserPath(svc.targetPath);

  if (svc.kind === 'launchd') {
    const domain = `gui/${process.getuid?.() ?? os.userInfo().uid}`;
    try {
      await execFileAsync('launchctl', ['bootout', `${domain}/${svc.label}`]);
    } catch {
      // already unloaded
    }
  } else {
    try {
      await execFileAsync('systemctl', ['--user', 'disable', '--now', 'skilld-agent.service']);
    } catch {
      // already disabled
    }
    try {
      await execFileAsync('systemctl', ['--user', 'daemon-reload']);
    } catch {
      // ignore
    }
  }

  try {
    await fsPromises.unlink(targetPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  return { ...svc, targetPath };
}
