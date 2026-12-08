import { Paths } from 'expo-file-system';
import { launchImageLibraryAsync, type ImagePickerAsset } from 'expo-image-picker';

function getFileName(asset: ImagePickerAsset): string {
  if (asset.fileName) {
    return asset.fileName;
  }
  const extension = Paths.extname(asset.uri);
  const suffix = /^\.[a-z0-9]+$/i.test(extension) ? extension : '.jpg';
  return `image_${Date.now()}${suffix}`;
}

/** 为首页上传和历史导入选择照片，并按选择器返回的文件确定名称。 */
export async function pickClipboardImage() {
  const { canceled, assets } = await launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 1,
  });
  const asset = assets?.[0];
  return { canceled, asset: asset && { ...asset, fileName: getFileName(asset) } };
}
