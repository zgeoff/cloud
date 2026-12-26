export function toATCDaemonProbeTarget(daemonName: string): string {
  // geoffcloud-ovh's keeps its bare name, so its ServiceMonitor, its series and its alert stay as they
  // were.
  return daemonName === 'geoffcloud-ovh' ? 'atc-daemon' : `atc-daemon-${daemonName}`;
}
