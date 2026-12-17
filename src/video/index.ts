/** Making the pictures of the screenshare and the camera: cameras, screens and windows, mixing sources, H.264 encoding, still images. */
export { CameraCapture, listCameras } from './capture/camera';
export { H264Encoder, type VideoFormat } from './encoding/h264';
export type { FrameOverlay } from './mixing/mixer';
export { PictureMaker, shapedFormat, type Part, type PictureChoice } from './mixing/pictureMaker';
export { knowScreens, listScreens, type Shareable } from './capture/screens';
export { VideoSources, type PictureSize } from './mixing/sources';
export { jpegFromFrame } from './mixing/still';
