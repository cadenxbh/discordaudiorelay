/** Discord's side: logging in, the REST API, the gateway, servers and channels, the screenshare connection, and sending video. */
export { fetchUser, login, sendSmsCode, submitMfaCode, submitSmsCode, type LoginResult } from './login/auth';
export { BrowserLogin, cleanBrowserLogin, findBrowser } from './login/browserLogin';
export { api, ApiError } from './client/client';
export { avatarUrl, Directory, type ChannelGroup, type RailEntry, type Server, type VoiceTarget } from './client/directory';
export { Gateway } from './client/gateway';
export { GoLive, type GoLiveState } from './stream/golive';
export { fetchImage } from './client/images';
export { QrLogin } from './login/qrLogin';
export { VIDEO_CODECS, VIDEO_ENCRYPTION, videoAttributes, VideoSender, videoSsrcs, type StreamVideo, type VideoSsrcs } from './stream/videoSender';
