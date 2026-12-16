/** Making the screenshare picture: cameras, mixing sources, H.264 encoding, still images. */
export { CameraCapture, listCameras } from './camera';
export { H264Encoder, type VideoFormat } from './h264';
export { VideoMixer, type FrameOverlay } from './mixer';
export { jpegFromFrame } from './still';
