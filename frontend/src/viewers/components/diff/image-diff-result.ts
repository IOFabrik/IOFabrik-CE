/** Two rendered images and what differs between them. An image is Base64 data without a data URL prefix, and is missing when that side does not exist. */
export interface ImageDiffResult {
  oldImage?: string;
  newImage?: string;
  diffImage?: string;
  mimeType: string;
  oldWidth: number;
  oldHeight: number;
  newWidth: number;
  newHeight: number;
  /** Size of the image file in bytes. */
  oldSize: number;
  newSize: number;
  diffPixelCount: number;
  totalPixels: number;
  isEqual: boolean;
  status: 'added' | 'modified' | 'deleted';
}
