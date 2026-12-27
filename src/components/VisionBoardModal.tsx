import { type DragEvent, useEffect, useRef, useState } from 'react';
import { Link2 } from 'lucide-react';
import {
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  Search,
  Trash2,
  Upload,
  X,
} from './Icon';
import { Button, Modal } from './ui';
import { useLanguage } from '../context/LanguageContext';
import type { Goal, UltimateGoal, VisionBoardItem, VisionBoardSourceType } from '../types';
import {
  compressImageFileToDataUrl,
  fetchVisionLinkPreview,
  isSafeVisionImageUrl,
  MAX_CAPTION_CHARS,
  searchVisionStockPhotos,
  type StockPhotoResult,
} from '../services/visionBoardService';

export type VisionModalTab = 'upload' | 'link' | 'search';

interface VisionBoardModalProps {
  initialTab?: VisionModalTab;
  editingItem?: VisionBoardItem | null;
  canMoveLeft?: boolean;
  canMoveRight?: boolean;
  isSignedIn: boolean;
  goals: Goal[];
  ultimateGoal?: UltimateGoal;
  onClose: () => void;
  onSaveNew: (payload: {
    imageUrl: string;
    sourceType: VisionBoardSourceType;
    sourceUrl?: string;
    attribution?: string;
    caption?: string;
    goalId: string | null;
    pillar?: string;
  }) => Promise<void> | void;
  onUpdateItem: (
    itemId: string,
    patch: { caption: string; goalId: string | null; pillar: string },
  ) => Promise<void> | void;
  onMoveItem?: (itemId: string, direction: -1 | 1) => void;
  onDeleteItem?: (itemId: string) => void;
}

const DIRECT_IMAGE_HOSTS = new Set([
  'images.unsplash.com',
  'images.pexels.com',
  'i.pinimg.com',
  'pbs.twimg.com',
  'lh3.googleusercontent.com',
]);

function isDirectImageHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return false;
    return (
      /\.(?:jpe?g|png|webp|gif)$/i.test(u.pathname) ||
      DIRECT_IMAGE_HOSTS.has(u.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function VisionBoardModal({
  initialTab = 'upload',
  editingItem = null,
  canMoveLeft = false,
  canMoveRight = false,
  isSignedIn,
  goals,
  ultimateGoal,
  onClose,
  onSaveNew,
  onUpdateItem,
  onMoveItem,
  onDeleteItem,
}: VisionBoardModalProps) {
  const { l } = useLanguage();
  const isEditing = Boolean(editingItem);

  const [tab, setTab] = useState<VisionModalTab>(initialTab);
  const [imageUrl, setImageUrl] = useState(editingItem?.imageUrl ?? '');
  const [sourceType, setSourceType] = useState<VisionBoardSourceType>(editingItem?.sourceType ?? 'upload');
  const [sourceUrl, setSourceUrl] = useState(editingItem?.sourceUrl ?? '');
  const [attribution, setAttribution] = useState(editingItem?.attribution ?? '');
  const [caption, setCaption] = useState(editingItem?.caption ?? '');
  const [goalId, setGoalId] = useState<string>(editingItem?.goalId ?? '');
  const [pillar, setPillar] = useState<string>(editingItem?.pillar ?? '');

  const [linkInput, setLinkInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [stockResults, setStockResults] = useState<StockPhotoResult[]>([]);
  const [stockConfigured, setStockConfigured] = useState<boolean | null>(null);
  const [stockProviderUsed, setStockProviderUsed] = useState<'unsplash' | 'pexels' | null>(null);
  const [stockSearched, setStockSearched] = useState(false);

  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeGoals = goals.filter(g => g.status === 'active');
  const completedGoals = goals.filter(g => g.status === 'completed');
  const pillars = ultimateGoal?.pillars ?? [];

  const searchSuggestions = [
    ...pillars.slice(0, 3),
    ...activeGoals.slice(0, 2).map(g => g.title),
    'minimal workspace',
    'mountain summit',
  ]
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 6);

  useEffect(() => {
    setError('');
  }, [tab]);

  useEffect(() => {
    setPreviewFailed(false);
  }, [imageUrl]);

  const handleFile = async (file: File | undefined | null) => {
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      setImageUrl(dataUrl);
      setSourceType('upload');
      setSourceUrl('');
      setAttribution('');
    } catch (err) {
      setError(err instanceof Error ? err.message : l('Could not process that image.', 'Gambar tidak dapat diproses.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    void handleFile(file);
  };

  const handleFetchLink = async () => {
    const trimmed = linkInput.trim();
    if (!trimmed) {
      setError(l('Paste a Pinterest pin link or HTTPS image URL first.', 'Tempel tautan pin Pinterest atau URL gambar HTTPS terlebih dahulu.'));
      return;
    }
    setError('');

    // Fast local path for direct HTTPS image URLs (works signed-in or signed-out)
    if (isDirectImageHttpsUrl(trimmed) && !isSignedIn) {
      setImageUrl(trimmed);
      setSourceUrl(trimmed);
      setSourceType(trimmed.includes('pinimg.com') ? 'pinterest' : 'url');
      setAttribution('');
      return;
    }

    if (!isSignedIn) {
      setError(
        l(
          'Sign in to pull previews from Pinterest pin pages, or paste a direct .jpg / .png / .webp HTTPS image URL.',
          'Masuk untuk mengambil pratinjau dari halaman pin Pinterest, atau tempel tautan langsung .jpg / .png / .webp HTTPS.',
        ),
      );
      return;
    }

    setBusy(true);
    try {
      const preview = await fetchVisionLinkPreview(trimmed);
      setImageUrl(preview.imageUrl);
      setSourceUrl(preview.sourceUrl);
      setSourceType(preview.sourceType);
      setAttribution(preview.sourceType === 'pinterest' ? 'Pinterest' : '');
      if (!caption && preview.title) {
        setCaption(preview.title.slice(0, MAX_CAPTION_CHARS));
      }
    } catch (err) {
      // Fallback: if the user pasted a valid direct HTTPS image URL, still let them use it
      if (isDirectImageHttpsUrl(trimmed)) {
        setImageUrl(trimmed);
        setSourceUrl(trimmed);
        setSourceType(trimmed.includes('pinimg.com') ? 'pinterest' : 'url');
      } else {
        setError(err instanceof Error ? err.message : l('Could not load a preview from that link.', 'Gagal memuat pratinjau dari tautan tersebut.'));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSearch = async (queryOverride?: string) => {
    const q = (queryOverride ?? searchQuery).trim();
    if (queryOverride !== undefined) setSearchQuery(queryOverride);
    if (!q) return;
    if (!isSignedIn) {
      setError(
        l(
          'Sign in to browse Unsplash / Pexels photos, or upload / paste an image URL.',
          'Masuk untuk mencari foto Unsplash / Pexels, atau unggah / tempel tautan gambar.',
        ),
      );
      return;
    }
    setError('');
    setBusy(true);
    setStockSearched(true);
    try {
      const res = await searchVisionStockPhotos(q);
      setStockConfigured(res.configured);
      setStockProviderUsed(res.providerUsed);
      setStockResults(res.results);
    } catch (err) {
      setError(err instanceof Error ? err.message : l('Could not search photos right now.', 'Pencarian foto sedang tidak tersedia.'));
    } finally {
      setBusy(false);
    }
  };

  const handleSelectStock = (photo: StockPhotoResult) => {
    setImageUrl(photo.imageUrl);
    setSourceType(photo.sourceType);
    setSourceUrl(photo.sourceUrl);
    setAttribution(photo.attribution);
    if (!caption) {
      setCaption(photo.alt.slice(0, MAX_CAPTION_CHARS));
    }
  };

  const handleSubmit = async () => {
    setError('');
    setSaving(true);
    try {
      if (isEditing && editingItem) {
        await onUpdateItem(editingItem.id, {
          caption: caption.trim().slice(0, MAX_CAPTION_CHARS),
          goalId: goalId || null,
          pillar: pillar.trim(),
        });
      } else {
        if (!imageUrl || !isSafeVisionImageUrl(imageUrl)) {
          setError(l('Add or pick an image first.', 'Tambahkan atau pilih gambar terlebih dahulu.'));
          setSaving(false);
          return;
        }
        await onSaveNew({
          imageUrl,
          sourceType,
          sourceUrl: sourceUrl || undefined,
          attribution: attribution || undefined,
          caption: caption.trim() ? caption.trim().slice(0, MAX_CAPTION_CHARS) : undefined,
          goalId: goalId || null,
          pillar: pillar.trim() || undefined,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : l('Could not save this visual.', 'Gagal menyimpan gambar ini.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={isEditing ? l('Edit vision tile', 'Ubah gambar visi') : l('Add to vision board', 'Tambah ke papan visi')}
      eyebrow={isEditing ? l('vision board · edit', 'papan visi · ubah') : l('vision board · add visual', 'papan visi · tambah gambar')}
      onClose={onClose}
    >
      <div className="form-grid">
        {!isEditing && (
          <>
            <div className="vb-modal-tabs" role="tablist" aria-label={l('Image source', 'Sumber gambar')}>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'upload'}
                className={`vb-tab-btn${tab === 'upload' ? ' is-active' : ''}`}
                onClick={() => setTab('upload')}
              >
                <Upload size={14} aria-hidden="true" />
                {l('Upload', 'Unggah')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'link'}
                className={`vb-tab-btn${tab === 'link' ? ' is-active' : ''}`}
                onClick={() => setTab('link')}
              >
                <Link2 size={14} aria-hidden="true" />
                {l('Pinterest / URL', 'Pinterest / URL')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'search'}
                className={`vb-tab-btn${tab === 'search' ? ' is-active' : ''}`}
                onClick={() => setTab('search')}
              >
                <Search size={14} aria-hidden="true" />
                {l('Search photos', 'Cari foto')}
              </button>
            </div>

            {tab === 'upload' && (
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  hidden
                  onChange={e => {
                    void handleFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className={`vb-dropzone${dragActive ? ' is-drag' : ''}`}
                  style={{ width: '100%' }}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={e => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={handleDrop}
                  disabled={busy}
                >
                  {busy ? (
                    <LoaderCircle size={18} className="spin" aria-hidden="true" />
                  ) : (
                    <Upload size={18} aria-hidden="true" />
                  )}
                  <span style={{ fontSize: 13, fontWeight: 500, color: '#f5f5f3' }}>
                    {busy
                      ? l('Optimizing image...', 'Mengoptimalkan gambar...')
                      : l('Drop an image here or click to choose', 'Tarik gambar ke sini atau klik untuk memilih')}
                  </span>
                  <small style={{ fontSize: 11.5 }}>
                    {l('JPEG, PNG, or WebP · automatically compressed for fast loading', 'JPEG, PNG, atau WebP · dikompres otomatis agar cepat dimuat')}
                  </small>
                </button>
              </div>
            )}

            {tab === 'link' && (
              <div className="field">
                <label htmlFor="vb-link-input">
                  {l('Paste Pinterest Pin URL or direct HTTPS image link', 'Tempel tautan Pin Pinterest atau URL gambar HTTPS')}
                </label>
                <div className="vb-inline-row">
                  <input
                    id="vb-link-input"
                    type="url"
                    placeholder="https://www.pinterest.com/pin/... or https://..."
                    value={linkInput}
                    onChange={e => setLinkInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleFetchLink();
                      }
                    }}
                  />
                  <Button variant="outline" onClick={() => void handleFetchLink()} disabled={busy}>
                    {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : l('Fetch', 'Ambil')}
                  </Button>
                </div>
                <small style={{ color: '#9ba3b0', fontSize: 11.5 }}>
                  {l(
                    'Public Pinterest pins and pin.it links pull their image automatically. You can also paste any direct image URL.',
                    'Pin Pinterest publik dan tautan pin.it akan mengambil gambarnya otomatis. Anda juga bisa menempel URL gambar langsung.',
                  )}
                </small>
              </div>
            )}

            {tab === 'search' && (
              <div className="field" style={{ gap: 10 }}>
                <div className="vb-inline-row">
                  <input
                    type="search"
                    aria-label={l('Search stock photos', 'Cari foto stok')}
                    placeholder={l('e.g. calm morning desk, marathon finish, Kyoto...', 'mis. meja pagi tenang, garis finis maraton...')}
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleSearch();
                      }
                    }}
                  />
                  <Button variant="outline" onClick={() => void handleSearch()} disabled={busy}>
                    {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : l('Search', 'Cari')}
                  </Button>
                </div>

                {searchSuggestions.length > 0 && (
                  <div className="vb-suggestion-chips">
                    {searchSuggestions.map(term => (
                      <button
                        key={term}
                        type="button"
                        className="vb-chip-btn"
                        onClick={() => void handleSearch(term)}
                      >
                        {term}
                      </button>
                    ))}
                  </div>
                )}

                {stockConfigured === false && (
                  <div className="vb-info">
                    {l(
                      'Built-in Unsplash / Pexels browsing activates once UNSPLASH_ACCESS_KEY or PEXELS_API_KEY is added in server environment secrets. Upload and Pinterest / URL paste work immediately.',
                      'Pencarian foto Unsplash / Pexels aktif setelah UNSPLASH_ACCESS_KEY atau PEXELS_API_KEY ditambahkan di secret server. Unggah foto dan tempel tautan Pinterest / URL sudah langsung bisa digunakan.',
                    )}
                  </div>
                )}

                {stockResults.length > 0 && (
                  <>
                    <div className="vb-stock-grid" role="listbox" aria-label={l('Photo search results', 'Hasil pencarian foto')}>
                      {stockResults.map(photo => (
                        <button
                          key={photo.id}
                          type="button"
                          role="option"
                          aria-selected={imageUrl === photo.imageUrl}
                          className={`vb-stock-item${imageUrl === photo.imageUrl ? ' is-selected' : ''}`}
                          onClick={() => handleSelectStock(photo)}
                          title={photo.attribution}
                        >
                          <img src={photo.thumbUrl} alt={photo.alt} loading="lazy" referrerPolicy="no-referrer" />
                        </button>
                      ))}
                    </div>
                    {stockProviderUsed && (
                      <span className="vb-source-credit">
                        {stockProviderUsed === 'unsplash' ? 'POWERED BY UNSPLASH' : 'POWERED BY PEXELS'}
                      </span>
                    )}
                  </>
                )}

                {stockSearched && stockConfigured === true && !busy && stockResults.length === 0 && (
                  <div className="vb-info">
                    {l('No photos matched that search. Try a simpler phrase.', 'Tidak ada foto yang cocok. Coba kata kunci yang lebih sederhana.')}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {imageUrl && (
          <div className="vb-preview-box">
            {previewFailed ? (
              <div className="vb-tile-fallback">
                <span>
                  {l(
                    'Could not load this image URL. Try uploading the image or pasting a direct image link.',
                    'Tautan gambar ini tidak dapat dimuat. Coba unggah gambar atau tempel tautan gambar langsung.',
                  )}
                </span>
              </div>
            ) : (
              <img
                src={imageUrl}
                alt={caption || l('Vision preview', 'Pratinjau visi')}
                referrerPolicy="no-referrer"
                onError={() => {
                  setPreviewFailed(true);
                  setError(
                    l(
                      'That URL could not be displayed as an image. Try uploading it or pasting a direct image link.',
                      'URL tersebut tidak bisa ditampilkan sebagai gambar. Coba unggah langsung atau tempel tautan gambar langsung.',
                    ),
                  );
                }}
              />
            )}
            {!isEditing && (
              <button
                type="button"
                className="vb-tile-edit"
                style={{ opacity: 1 }}
                aria-label={l('Clear selected image', 'Hapus gambar terpilih')}
                onClick={() => {
                  setImageUrl('');
                  setSourceUrl('');
                  setAttribution('');
                  setPreviewFailed(false);
                  setError('');
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        <div className="field">
          <label htmlFor="vb-caption">{l('Caption (optional)', 'Keterangan (opsional)')}</label>
          <input
            id="vb-caption"
            type="text"
            maxLength={MAX_CAPTION_CHARS}
            placeholder={l('Why does this matter to you?', 'Mengapa ini berarti bagimu?')}
            value={caption}
            onChange={e => setCaption(e.target.value)}
          />
        </div>

        <div className="vb-meta-grid">
          <div className="field">
            <label htmlFor="vb-goal">{l('Link to Goal', 'Hubungkan ke Tujuan')}</label>
            <select id="vb-goal" value={goalId} onChange={e => setGoalId(e.target.value)}>
              <option value="">{l('General / Atmosphere', 'Umum / Atmosfer')}</option>
              {activeGoals.length > 0 && (
                <optgroup label={l('Active goals', 'Tujuan aktif')}>
                  {activeGoals.map(g => (
                    <option key={g.id} value={g.id}>{g.title}</option>
                  ))}
                </optgroup>
              )}
              {completedGoals.length > 0 && (
                <optgroup label={l('Conquered', 'Tercapai')}>
                  {completedGoals.map(g => (
                    <option key={g.id} value={g.id}>{g.title}</option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          <div className="field">
            <label htmlFor="vb-pillar">{l('Ultimate Goal pillar', 'Pilar Tujuan Akhir')}</label>
            <select id="vb-pillar" value={pillar} onChange={e => setPillar(e.target.value)}>
              <option value="">{l('None', 'Tidak ada')}</option>
              {pillars.map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
        </div>

        {attribution && <span className="vb-source-credit">{attribution}</span>}

        {error && <div className="vb-error" role="alert">{error}</div>}

        <div className="modal-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          {isEditing && editingItem ? (
            <div className="vb-edit-order">
              {onMoveItem && (
                <>
                  <Button
                    variant="outline"
                    disabled={!canMoveLeft}
                    onClick={() => onMoveItem(editingItem.id, -1)}
                    aria-label={l('Move earlier', 'Geser ke kiri')}
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!canMoveRight}
                    onClick={() => onMoveItem(editingItem.id, 1)}
                    aria-label={l('Move later', 'Geser ke kanan')}
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                  </Button>
                </>
              )}
              {onDeleteItem && (
                <Button
                  variant="danger"
                  onClick={() => {
                    onDeleteItem(editingItem.id);
                    onClose();
                  }}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  {l('Remove', 'Hapus')}
                </Button>
              )}
            </div>
          ) : (
            <span />
          )}

          <div style={{ display: 'inline-flex', gap: 8 }}>
            <Button variant="ghost" onClick={onClose}>{l('Cancel', 'Batal')}</Button>
            <Button
              variant="solid"
              onClick={() => void handleSubmit()}
              disabled={saving || busy || (!isEditing && (!imageUrl || previewFailed))}
            >
              {saving ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : null}
              {isEditing ? l('Save changes', 'Simpan') : l('Add visual', 'Tambah gambar')}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
