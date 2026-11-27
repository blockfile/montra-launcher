import { useEffect, useRef, useState } from 'react';
import limits from '../../../shared/inputLimits.js';
import { uploadLogo } from '../api.js';

const { IMAGE_TYPES, LIMITS, validateImage } = limits;

// Montra's own create form takes the same four types and the same 2 MB. They are
// checked here first so a bad file fails at once instead of after a round trip.
// GIF is allowed but not endorsed: it pins and launches fine, and the logo is
// written into the token for good, but whether each site animates it or shows
// one frame is up to that site. Test on a throwaway launch before spending a real one.

// Width and height come from decoding the file in the browser; validateImage needs numbers.
function readSize(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('The image could not be decoded.'));
    img.src = url;
  });
}

/**
 * The token's logo. Picking a file uploads it at once through the backend to
 * Montra's metadata API and shows the ipfs:// URI it came back with; an
 * ipfs:// URI can also be pasted. `onChange` gets the URI, or '' when cleared.
 * `onBusy` (optional) tells the form an upload is in flight.
 */
export default function LogoField({ value, onChange, onBusy }) {
  const [confirmed, setConfirmed] = useState(false);
  const [preview, setPreview] = useState('');
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  const objectUrl = useRef('');

  // Object URLs leak until revoked, and this component outlives many picks.
  function showPreview(url) {
    if (objectUrl.current && objectUrl.current !== url) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = url.startsWith('blob:') ? url : '';
    setPreview(url);
  }
  useEffect(
    () => () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    },
    []
  );

  function clear() {
    showPreview('');
    setFileName('');
    setError('');
    onChange('');
  }

  // A failed pick discards whatever logo was set, thumbnail included: the field
  // must never show an image that no longer backs the value the launch would use.
  function fail(message) {
    showPreview('');
    setFileName('');
    onChange('');
    setError(message);
  }

  async function pick(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;

    setError('');
    onChange('');
    const url = URL.createObjectURL(file);
    let size;
    try {
      size = await readSize(url);
    } catch (err) {
      URL.revokeObjectURL(url);
      return fail(err.message);
    }
    const problems = validateImage({ bytes: file.size, type: file.type, width: size.width, height: size.height });
    if (problems.length) {
      URL.revokeObjectURL(url);
      return fail(problems[0]);
    }

    showPreview(url);
    setFileName(file.name);
    setBusy(true);
    if (onBusy) onBusy(true);
    try {
      const { uri } = await uploadLogo(file);
      onChange(uri);
    } catch (err) {
      fail(err.message);
    } finally {
      setBusy(false);
      if (onBusy) onBusy(false);
    }
  }

  return (
    // A div, not a label: the confirm checkbox gets its own label, so clicking
    // the caption, thumbnail or hint cannot toggle it off.
    <div className="wide logo">
      Logo
      <label className="logoConfirm">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        I understand the image is uploaded through Montra&apos;s metadata API and pinned to public IPFS once the launch
        is seen.
      </label>
      <input ref={input} type="file" accept={IMAGE_TYPES.join(',')} onChange={pick} style={{ display: 'none' }} />
      <span className="logoBox">
        {preview ? <img className="logoThumb" src={preview} alt="" /> : <span className="logoThumb empty" />}
        <span className="logoMeta">
          <button type="button" className="ghost" disabled={!confirmed || busy} onClick={() => input.current.click()}>
            {busy ? 'Uploading image…' : confirmed ? (value ? 'Replace image' : 'Choose image') : 'Confirm public upload first'}
          </button>
          <span className="hint">
            {error ? (
              <span className="logoError">{error}</span>
            ) : (
              value || `${fileName || 'PNG, JPEG, WebP or GIF'} · ${LIMITS.imageBytes / (1024 * 1024)} MB max · at least ${LIMITS.imageMinPx}×${LIMITS.imageMinPx}`
            )}
          </span>
        </span>
        {value && !busy && (
          <button type="button" className="ghost" aria-label="Remove the logo" onClick={clear}>
            ✕
          </button>
        )}
      </span>
      <input
        aria-label="Logo URI"
        placeholder="or paste an ipfs:// URI"
        value={value || ''}
        disabled={busy}
        onChange={(e) => {
          showPreview('');
          setError('');
          onChange(e.target.value.trim());
        }}
      />
    </div>
  );
}
