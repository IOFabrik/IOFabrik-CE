import l5xController from '../../../viewers/components/shared/__fixtures__/l5x/controller-rll-v35.L5X?raw';
import { reviewAcdPreview } from './review-acd-fixtures';
import { binaryReviewFiles } from './review-binary-fixtures';
import { galleryEdgeFiles } from './review-gallery-edge-fixtures';
import { alarmLimitsChange, startupLadderChange, startupLadderConflict } from './review-ladder-fixture';
import type { ReviewEvidence, ReviewFile, ReviewSubject, ReviewVersion } from './review-state';

export const reviewSubjects: readonly ReviewSubject[] = [
  {
    id: 'merge-main',
    kind: 'merge',
    title: 'Review merge into main',
    description: 'Inspect the mixer controls before bringing them into main.',
    currentBranch: 'main',
    incomingBranch: 'mixer-controls',
    actionLabel: 'Merge',
    readOnly: false,
  },
  {
    id: 'merge-release',
    kind: 'merge',
    title: 'Review merge into release/line-1',
    description: 'Check the mixer changes against the Line 1 release.',
    currentBranch: 'release/line-1',
    incomingBranch: 'mixer-controls',
    actionLabel: 'Merge',
    readOnly: false,
  },
  {
    id: 'change-request-315',
    kind: 'change-request',
    title: 'Guard refresh',
    description: 'Review changes to the guard routines for integration.',
    currentBranch: 'integration',
    incomingBranch: 'guard-refresh',
    actionLabel: 'Open on GitHub',
    readOnly: true,
    requestUrl: 'https://github.com/IOFabrik/IOFabrik-CE/pulls',
    request: { number: 315, author: 'automation-team', reviewDecision: 'REVIEW_REQUIRED', updatedAt: '2026-12-05T10:00:00Z' },
  },
  {
    id: 'change-request-316',
    kind: 'change-request',
    title: 'Startup checks',
    description: 'Update the startup timeout and the operator startup checks.',
    currentBranch: 'main',
    incomingBranch: 'startup-checks',
    actionLabel: 'Open on GitHub',
    readOnly: true,
    requestUrl: 'https://github.com/IOFabrik/IOFabrik-CE/pulls',
    request: { number: 316, author: 'commissioning-team', reviewDecision: 'REVIEW_REQUIRED', updatedAt: '2026-12-04T10:00:00Z' },
  },
  {
    id: 'sync-mixer',
    kind: 'sync',
    title: 'Review mixer updates',
    description: 'Choose which versions to keep before sharing the mixer updates.',
    currentBranch: 'mixer-controls',
    incomingBranch: 'origin/mixer-controls',
    actionLabel: 'Sync',
    readOnly: false,
  },
  {
    id: 'recovery-mixer',
    kind: 'merge-recovery',
    title: 'Resume the mixer merge',
    description: 'Continue the interrupted merge into main.',
    currentBranch: 'main',
    incomingBranch: 'mixer-controls',
    actionLabel: 'Finish merge',
    readOnly: false,
  },
];

const present = (fingerprint: string, content?: string): ReviewVersion => ({ state: 'present', fingerprint, content });
const absent = (fingerprint: string): ReviewVersion => ({ state: 'absent', fingerprint });
const unavailable = (error: string): ReviewVersion => ({ state: 'unavailable', error });

function acd(fingerprint: string, logic: string, interlocks: string): Extract<ReviewVersion, { state: 'present' }> {
  const logicSource = `${logic}\n`;
  const interlockSource = `${interlocks}\n`;
  return {
    state: 'present',
    fingerprint,
    content: `(* Logic *)\n${logicSource}\n(* Interlocks *)\n${interlockSource}`,
    previewFiles: reviewAcdPreview(logicSource, interlockSource),
  };
}

function ladder(fingerprint: string, instruction: string, increment: number): ReviewVersion {
  return present(fingerprint, l5xController
    .replace('XIC(ControllerState.Ready)OTE(ProgramReady);', instruction)
    .replace('ADD(ControllerState.Count,1,ControllerState.Count);', `ADD(ControllerState.Count,${increment},ControllerState.Count);`));
}

const mixerStart = 'Mixer_Run := Start_PB;';
const mixerGuard = 'Mixer_Run := Start_PB AND Guard_Closed;';
const mixerPermissive = 'Mixer_Permissive := Guard_Closed;';
const mixerReset = 'Mixer_Permissive := Guard_Closed AND Reset_Complete;';

const cleanACD: ReviewFile = {
  id: 'mixer',
  path: 'logic/Mixer.ACD',
  format: 'acd',
  status: 'modified',
  conflicted: false,
  base: acd('mixer-base', mixerStart, mixerPermissive),
  current: acd('mixer-current', mixerStart, mixerReset),
  incoming: acd('mixer-incoming-1', mixerGuard, mixerPermissive),
  merged: acd('mixer-merged-1', mixerGuard, mixerReset),
};

const refreshedMixerLogic = 'Mixer_Run := Start_PB AND Guard_Closed AND Speed_OK;';
const refreshedACD: ReviewFile = {
  ...cleanACD,
  incoming: acd('mixer-incoming-2', refreshedMixerLogic, mixerPermissive),
  merged: acd('mixer-merged-2', refreshedMixerLogic, mixerReset),
};

const guardIncoming = acd('guard-incoming', 'Guard_OK := Door_Closed AND Pressure_OK;\nAlarmDelay_ms := 700;', 'Permit := Guard_OK AND Valve_Closed;');

const guardACD: ReviewFile = {
  id: 'guard',
  path: 'logic/TankGuard.ACD',
  format: 'acd',
  status: 'modified',
  conflicted: true,
  base: acd('guard-base', 'Guard_OK := Door_Closed;\nAlarmDelay_ms := 500;', 'Permit := Guard_OK;'),
  current: acd('guard-current', 'Guard_OK := Door_Closed AND EStop_OK;\nAlarmDelay_ms := 700;', 'Permit := Guard_OK AND Reset_Complete;'),
  incoming: guardIncoming,
};

const l5xConflict: ReviewFile = {
  id: 'interlocks',
  path: 'logic/Interlocks.L5X',
  format: 'l5x',
  status: 'modified',
  conflicted: true,
  base: ladder('interlocks-base', 'XIC(ControllerState.Ready)OTE(ProgramReady);', 1),
  current: ladder('interlocks-current', 'XIC(ControllerState.Ready)XIC(LocalPermit)OTE(ProgramReady);', 2),
  incoming: ladder('interlocks-incoming-1', 'XIC(ControllerState.Ready)XIC(RemotePermit)OTE(ProgramReady);', 2),
};

const refreshedL5X: ReviewFile = {
  ...l5xConflict,
  incoming: ladder('interlocks-incoming-2', 'XIC(ControllerState.Ready)XIC(RemotePermit)XIC(GuardOK)OTE(ProgramReady);', 2),
};

const textConflict: ReviewFile = {
  id: 'settings',
  path: 'settings/mixer.ini',
  format: 'text',
  status: 'modified',
  conflicted: true,
  base: present('settings-base', 'speed=100\ntimeout=10\nmode=hand\n'),
  current: present('settings-current', 'speed=125\ntimeout=20\nmode=hand\n'),
  incoming: present('settings-incoming', 'speed=150\ntimeout=20\nmode=auto\n'),
};

const prettyError = 'The project preview could not be opened.';
const readError = 'The captured version could not be read.';
const unavailableComparison = { prettyError: readError, rawError: readError };
const fallbackACD: ReviewFile = {
  ...guardACD,
  id: 'guard-pretty-fallback',
  path: 'logic/GuardPreviewUnavailable.ACD',
  incoming: guardIncoming,
  comparisons: { incoming: { prettyError } },
};

const partialL5X: ReviewFile = {
  ...l5xConflict,
  id: 'interlocks-partial',
  path: 'logic/InterlocksIncomingUnavailable.L5X',
  incoming: unavailable(readError),
  comparisons: { incoming: unavailableComparison },
};

const totalError: ReviewFile = {
  ...textConflict,
  id: 'total-error',
  path: 'settings/ControllerUnavailable.ini',
  base: unavailable(readError),
  current: unavailable(readError),
  incoming: unavailable(readError),
  comparisons: { current: unavailableComparison, incoming: unavailableComparison },
};

const unreadableBase: ReviewFile = {
  ...textConflict,
  id: 'unreadable-base',
  path: 'settings/UnreadableBase.ini',
  base: unavailable('The Base version could not be read.'),
  comparisons: {
    current: { prettyError: 'The Base version could not be read.', rawError: 'The Base version could not be read.' },
    incoming: { prettyError: 'The Base version could not be read.', rawError: 'The Base version could not be read.' },
  },
};

const addAdd: ReviewFile = {
  ...textConflict,
  id: 'shift-notes',
  path: 'notes/shift.txt',
  status: 'added',
  base: absent('shift-notes-base-absent'),
  current: present('shift-notes-current', 'Verify the local reset button.\n'),
  incoming: present('shift-notes-incoming', 'Verify the remote stop button.\n'),
};

const deletedSide: ReviewFile = {
  ...textConflict,
  id: 'legacy-start',
  path: 'notes/legacy-start.txt',
  status: 'deleted',
  base: present('legacy-start-base', 'The old startup procedure uses a manual reset.\n'),
  current: present('legacy-start-current', 'The old startup procedure uses a manual reset. Isolate Line 1 first.\n'),
  incoming: absent('legacy-start-incoming-absent'),
};

const renamed: ReviewFile = {
  ...textConflict,
  id: 'shift-checklist',
  path: 'notes/shift-checklist.txt',
  previousPath: 'notes/startup-checklist.txt',
  status: 'renamed',
  conflicted: false,
  base: present('checklist-base', 'Confirm all guards are closed.\n'),
  current: present('checklist-base', 'Confirm all guards are closed.\n'),
  incoming: present('checklist-incoming', 'Confirm all guards are closed.\nConfirm shift lead signoff.\n'),
};

const binaryError = 'A content diff is unavailable for this binary file.';
const binary: ReviewFile = {
  ...textConflict,
  id: 'panel-art',
  path: 'panel/Line1.bin',
  format: 'binary',
  base: present('panel-base'),
  current: present('panel-current'),
  incoming: unavailable(binaryError),
  comparisons: {
    current: { prettyError: binaryError, rawError: binaryError },
    incoming: { prettyError: binaryError, rawError: binaryError },
  },
};

const releaseSettings: ReviewFile = {
  ...textConflict,
  base: present('release-settings-base', 'speed=100\ntimeout=10\nmode=hand\n'),
  current: present('release-settings-current', 'speed=90\ntimeout=15\nmode=hand\n'),
};

const requestCleanACD: ReviewFile = {
  ...cleanACD,
  id: 'request-clean-acd',
  path: 'logic/GuardSetup.ACD',
  base: acd('request-guard-base', 'Guard_OK := Door_Closed;', 'Permit := Guard_OK;'),
  current: acd('request-guard-target', 'Guard_OK := Door_Closed;', 'Permit := Guard_OK AND Reset_Complete;'),
  incoming: acd('request-guard-source', 'Guard_OK := Door_Closed AND EStop_OK;', 'Permit := Guard_OK;'),
  merged: acd('request-guard-merged', 'Guard_OK := Door_Closed AND EStop_OK;', 'Permit := Guard_OK AND Reset_Complete;'),
};

const requestGuard: ReviewFile = {
  ...startupLadderConflict,
  id: 'request-guard',
  path: 'logic/GuardOverride.ACD',
};

const requestInterlocks: ReviewFile = {
  ...l5xConflict,
  id: 'request-interlocks',
  path: 'logic/GuardInterlocks.L5X',
  base: ladder('request-interlocks-base', 'XIC(ControllerState.Ready)OTE(ProgramReady);', 1),
  current: ladder('request-interlocks-target', 'XIC(ControllerState.Ready)XIC(LocalPermit)OTE(ProgramReady);', 3),
  incoming: ladder('request-interlocks-source', 'XIC(ControllerState.Ready)XIC(RemotePermit)OTE(ProgramReady);', 3),
};

const mainFiles = [
  cleanACD, startupLadderConflict, alarmLimitsChange, guardACD, l5xConflict, textConflict, fallbackACD, partialL5X,
  unreadableBase, totalError, addAdd, deletedSide, renamed, binary,
  ...binaryReviewFiles,
  ...galleryEdgeFiles,
];
const refreshedMainFiles = mainFiles.map(file => {
  if (file.id === cleanACD.id) return refreshedACD;
  if (file.id === l5xConflict.id) return refreshedL5X;
  return file;
});

const fixtureFiles: Readonly<Record<string, readonly ReviewFile[]>> = {
  'merge-main': mainFiles,
  'merge-release': [startupLadderConflict, alarmLimitsChange, releaseSettings, renamed],
  'change-request-315': [requestCleanACD, startupLadderChange, requestGuard, requestInterlocks, alarmLimitsChange, ...binaryReviewFiles],
  'change-request-316': [startupLadderConflict, alarmLimitsChange, renamed],
  'sync-mixer': [textConflict],
  'recovery-mixer': [startupLadderConflict, alarmLimitsChange, textConflict, ...binaryReviewFiles.filter(file => file.path.endsWith('.pdf'))],
};

/** Count only refreshes of published evidence. Checks canceled before publication still load the initial fixture. */
export async function loadReviewFixture(subjectId: string, refreshAttempt = 0): Promise<ReviewEvidence> {
  const files = fixtureFiles[subjectId];
  if (!files) throw new Error('This review is unavailable.');

  await new Promise<void>(resolve => setTimeout(resolve, subjectId === 'merge-main' ? 350 : 150));
  if (subjectId === 'merge-main' && refreshAttempt === 1) throw new Error('Could not refresh the review. Try again.');
  const refreshed = subjectId === 'merge-main' && refreshAttempt > 1;
  return {
    revision: `${subjectId}:${refreshed ? '2' : '1'}`,
    files: refreshed ? refreshedMainFiles : files,
    totalFileCount: subjectId === 'change-request-316' ? 4 : undefined,
    recovery: subjectId === 'recovery-mixer' ? { selectedFileId: startupLadderConflict.id, choices: { [textConflict.id]: 'current' } } : undefined,
  };
}
