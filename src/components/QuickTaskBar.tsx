import { useState, type FormEvent } from 'react';
import { Plus, SlidersHorizontal } from './Icon';
import { useLanguage } from '../context/LanguageContext';

interface QuickTaskBarProps {
  onQuickAdd?: (title: string) => void;
  onOpenFullModal: () => void;
}

export function QuickTaskBar({ onQuickAdd, onOpenFullModal }: QuickTaskBarProps) {
  const { l } = useLanguage();
  const [title, setTitle] = useState('');

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      onOpenFullModal();
      return;
    }
    if (onQuickAdd) {
      onQuickAdd(trimmed);
      setTitle('');
    } else {
      onOpenFullModal();
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      aria-label={l('Quick add task', 'Tambah tugas cepat')}
      className="flex flex-wrap items-center gap-2 border-b border-white/[0.1] pb-2.5 focus-within:border-[#d4ff3a]/70 transition-colors"
    >
      <Plus size={15} className="shrink-0 text-[#7c8596]" aria-hidden="true" />
      <input
        type="text"
        value={title}
        maxLength={180}
        onChange={e => setTitle(e.target.value)}
        placeholder={l('Add a task for today and press Enter…', 'Tambahkan tugas untuk hari ini lalu tekan Enter…')}
        aria-label={l('New task title', 'Judul tugas baru')}
        className="min-w-0 flex-1 bg-transparent py-1.5 text-[14.5px] text-[#f4f4ef] placeholder:text-[#6b7382] focus:outline-none"
      />
      <div className="flex shrink-0 items-center gap-2">
        {title.trim().length > 0 && (
          <button
            type="submit"
            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[#d4ff3a] px-3 text-[12.5px] font-semibold text-[#050608] transition-colors hover:bg-[#dcff5e]"
          >
            {l('Add', 'Tambah')}
          </button>
        )}
        <button
          type="button"
          onClick={onOpenFullModal}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap px-2 text-[12.5px] font-medium text-[#8b94a5] transition-colors hover:text-[#f4f4ef]"
          title={l('Open full task editor', 'Buka editor tugas lengkap')}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
          <span>{l('Details', 'Detail')}</span>
        </button>
      </div>
    </form>
  );
}
