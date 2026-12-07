// src/utils/avatar.js

export const ALLOWED_AVATAR_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
];

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export function isSafeAvatarImageSrc(avatar) {
  if (typeof avatar !== 'string' || !avatar.trim()) return false;
  return (
    /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(avatar) ||
    /^https?:\/\//i.test(avatar)
  );
}

export function validateAvatarFile(file) {
  if (!file) return { valid: false, message: 'No file selected' };
  if (!ALLOWED_AVATAR_MIME_TYPES.includes(file.type)) {
    return {
      valid: false,
      message: 'Invalid image format (only PNG, JPEG, WebP, or GIF allowed)',
    };
  }
  if (file.size > MAX_AVATAR_BYTES) {
    return {
      valid: false,
      message: 'Image size exceeds 5MB limit',
    };
  }
  return { valid: true };
}
