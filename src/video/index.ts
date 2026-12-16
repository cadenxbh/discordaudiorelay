/** Making the pictures of the screenshare and the camera: cameras, mixing sources, H.264 encoding, still images. */
export { CameraCapture, listCameras } from './camera';
export { H264Encoder, type VideoFormat } from './h264';
export type { FrameOverlay } from './mixer';
export { PictureMaker, type PictureChoice } from './pictureMaker';
export { VideoSources, type PictureSize } from './sources';
export { jpegFromFrame } from './still';
