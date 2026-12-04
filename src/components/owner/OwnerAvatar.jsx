import { useState } from 'react';

export const OWNER_PLACEHOLDER_AVATAR = '/imagenes/owner-tablet/avatar-provisional.webp';
export default function OwnerAvatar({ photoUrl, name = '', loading = 'lazy', className = '', workerId }) {
  const [failed, setFailed] = useState('');
  if (workerId && (!photoUrl || failed === photoUrl)) {
    const hash = [...String(workerId)].reduce((value,char)=>(value*31+char.charCodeAt(0))>>>0,0);
    const initials = name.trim().split(/\s+/).filter(Boolean).slice(0,2).map(part=>part[0]).join('').toLocaleUpperCase('es-BO');
    return <span className={`lia-initials ${className}`} style={{background: `hsl(${hash%360} 58% 88%)`,color:`hsl(${hash%360} 45% 25%)`}} role="img" aria-label={`Iniciales de ${name}`}>{initials}</span>;
  }
  const source = photoUrl && failed !== photoUrl ? photoUrl : OWNER_PLACEHOLDER_AVATAR;
  return <img className={className} src={source} alt={source === OWNER_PLACEHOLDER_AVATAR ? 'Avatar ilustrado provisional' : `Foto de ${name}`} loading={loading} decoding="async" width="112" height="112" onError={() => { if (source !== OWNER_PLACEHOLDER_AVATAR) setFailed(source); }} />;
}
