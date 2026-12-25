import type { AlertRuleGroup } from './build-alert-rules.ts';

// The host's nightly backup of the state no other backup covers (nixos/modules/host-state-backup.nix)
// writes when it last succeeded, and nothing else reports a run that never happens.
export function buildHostStateBackupRules(): AlertRuleGroup {
  return {
    name: 'geoff-cloud-backups',
    rules: [
      {
        // a day between runs and half a day of room, so one missed night fires
        alert: 'HostStateBackupStale',
        expr: 'time() - host_state_backup_last_success_timestamp_seconds > 129600 or absent(host_state_backup_last_success_timestamp_seconds)',
        for: '10m',
        labels: { severity: 'warning' },
        annotations: {
          summary:
            "geoffcloud-ovh's host state backup has reported no success in the last 36 hours, or reports nothing at all.",
          description:
            "Follow 'Find why a backup is missing' in docs/runbooks/host-state-backup.md.",
        },
      },
    ],
  };
}
