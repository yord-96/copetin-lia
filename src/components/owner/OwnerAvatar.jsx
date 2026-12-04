import { useState } from 'react';

export const OWNER_PLACEHOLDER_AVATAR = '/imagenes/owner-tablet/avatar-provisional.webp';
export default function OwnerAvatar({ photoUrl, name = '', loading = 'lazy', className = '' }) {
  const [failed, setFailed] = useState('');
  const source = photoUrl && failed !== photoUrl ? photoUrl : OWNER_PLACEHOLDER_AVATAR;
  return <img className={className} src={source} alt={source === OWNER_PLACEHOLDER_AVATAR ? 'Avatar ilustrado provisional' : `Foto de ${name}`} loading={loading} decoding="async" width="112" height="112" onError={() => { if (source !== OWNER_PLACEHOLDER_AVATAR) setFailed(source); }} />;
}
