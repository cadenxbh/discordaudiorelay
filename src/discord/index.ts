/** Discord's side: logging in, the REST API, the gateway, servers and channels, the screenshare connection, and sending video. */
export { fetchUser, login, sendSmsCode, submitMfaCode, submitSmsCode, type LoginResult } from './auth';
export { BrowserLogin, cleanBrowserLogin } from './browserLogin';
export { api, ApiError } from './client';
export { avatarUrl, Directory, type ChannelGroup, type RailEntry, type Server, type VoiceTarget } from './directory';
export { Gateway } from './gateway';
export { GoLive, type GoLiveState } from './golive';
export { fetchImage } from './images';
export { QrLogin } from './qrLogin';
export { VIDEO_CODECS, VIDEO_ENCRYPTION, videoAttributes, VideoSender, videoSsrcs, type StreamVideo, type VideoSsrcs } from './videoSender';
