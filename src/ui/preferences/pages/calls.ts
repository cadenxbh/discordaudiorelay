import { FollowPicker } from '../../channels/followPicker';
import type { AppWindow } from '../../windows/appWindow';
import type { PreferencePage } from '../preferenceTypes';
import { check, type SettingsDraft } from './rowMakers';

/** Getting into calls and out of them. */
export function calls(ui: AppWindow, { now, change }: SettingsDraft): PreferencePage {
  const v = () => now.follow;
  return {
    id: 'calls', title: 'Calls', rows: [], children: [
      {
        id: 'joining', title: 'Rejoin and pause', rows: [
          check('Rejoin my call automatically after restarting the app', () => now.rejoin, change.rejoin,
            { hint: 'Within 10 minutes. When off, a line at the top offers it.' }),
          check('Pause when nobody else is in the call', () => now.pauseAlone, change.pauseAlone, { hint: 'Nothing is sent until someone joins.', words: 'alone' }),
        ],
      },
      {
        id: 'follow', title: 'Follow', rows: [
          check('Follow someone between voice channels', () => v().enabled && !!v().person, (enabled) => change.follow({ enabled }),
            { enabled: () => !!v().person, hint: 'Joins the voice channel they are in, and moves when they move.' }),
          check('Leave the call when they leave', () => v().leave, (leave) => change.follow({ leave })),
          check('Show the server they are followed to', () => v().showServer, (showServer) => change.follow({ showServer }),
            { hint: 'The channel list goes to it when the relay does.', words: 'switch open jump go' }),
          check('Keep the screenshare and the camera as they were', () => v().keepVideo, (keepVideo) => change.follow({ keepVideo }),
            { hint: 'What was on goes on in the next call, and what was off stays off. When off, both end with the call, and start only if set to when joining.', words: 'video stream on move maintain' }),
          check('Stay out of AFK channels', () => v().skipAfk, (skipAfk) => change.follow({ skipAfk }),
            { hint: 'When they go to a server\'s AFK channel, the relay stays where it is. Nobody can speak there.', words: 'away idle' }),
          check('Disconnect when their channel can\'t be joined', () => v().leaveStuck, (leaveStuck) => change.follow({ leaveStuck }),
            { hint: 'When it is full or closed to the relay. When off, the relay stays in the call it is in.', words: 'full unable leave' }),
          {
            kind: 'widget', label: 'Who to follow', words: 'friends person user id',
            make: () => new FollowPicker(ui.follow, () => v().person, (person) => change.follow({ person, enabled: true })),
          },
        ],
      },
    ],
  };
}
