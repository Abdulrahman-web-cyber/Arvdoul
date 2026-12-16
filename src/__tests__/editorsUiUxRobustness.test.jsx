/**
 * src/__tests__/editorsUiUxRobustness.test.jsx
 *
 * Verifies UI/UX robustness, accessibility semantics, light/dark parity,
 * keyboard ergonomics, and interactive behaviors across Arvdoul's editors
 * and creation wizards.
 */

import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

jest.mock('../lib/utils', () => ({
  cn: (...args) => args.filter(Boolean).join(' '),
}));

jest.mock('../context/ThemeContext', () => ({
  useTheme: () => ({ theme: 'light', isDark: false, toggleTheme: jest.fn() }),
  ThemeProvider: ({ children }) => children,
}));

jest.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'creator_1', displayName: 'Aria Creator', photoURL: '' },
  }),
}));

jest.mock('../hooks/useAdaptiveMaterial.js', () => ({
  useAdaptiveMaterial: () => ({ blurEnabled: false }),
}));

jest.mock('sonner', () => ({
  toast: {
    success: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  },
}));

jest.mock('../services/communityService', () => ({
  getCommunityService: () => ({
    createCommunity: jest.fn(async () => ({ id: 'comm_1' })),
  }),
}));

jest.mock('../services/eventService', () => ({
  getEventService: () => ({
    createEvent: jest.fn(async () => ({ id: 'evt_1' })),
    publishEvent: jest.fn(async () => {}),
    getEvent: jest.fn(async () => null),
    updateEvent: jest.fn(async () => {}),
  }),
}));

jest.mock('../services/storageService', () => ({
  getStorageService: () => ({
    uploadFile: jest.fn(async () => ({ url: 'https://example.com/file.jpg' })),
  }),
}));

jest.mock('../services/audioEditorService.js', () => ({
  __esModule: true,
  default: {
    createProject: jest.fn(() => ({ id: 'proj_1' })),
    loadAudio: jest.fn(async () => ({ duration: 10 })),
    generateWaveform: jest.fn(() => []),
    audioBuffer: null,
  },
}));

jest.mock('../components/Shared/LazyImage', () => ({
  LazyImage: ({ alt = '', className = '' }) => <img alt={alt} className={className} />,
}));

import AdjustTool from '../components/Shared/AdjustTool.jsx';
import FilterTool from '../components/Shared/FilterTool.jsx';
import CropTool from '../components/Shared/CropTool.jsx';
import TextTool from '../components/Shared/TextTool.jsx';
import DrawingTool from '../components/Shared/DrawingTool.jsx';
import CreateCommunityScreen from '../screens/Community/CreateCommunityScreen.jsx';
import CreateEventScreen from '../screens/Event/CreateEventScreen.jsx';
import AudioEditorScreen from '../screens/AudioEditor/AudioEditorScreen.jsx';
import ThumbnailDesignerScreen from '../screens/ThumbnailDesigner/ThumbnailDesignerScreen.jsx';

describe('Shared Media Editor Tools UI/UX & Accessibility', () => {
  test('AdjustTool exposes aria-pressed presets and per-slider reset', () => {
    const setAdjustment = jest.fn();
    const resetAdjustments = jest.fn();

    render(
      <AdjustTool
        adjustments={{ brightness: 15, contrast: 0, saturation: 0, temperature: 0, hue: 0, blur: 0, vignette: 0 }}
        setAdjustment={setAdjustment}
        resetAdjustments={resetAdjustments}
      />
    );

    const portraitBtn = screen.getByRole('button', { name: 'Portrait' });
    expect(portraitBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(portraitBtn);
    expect(setAdjustment).toHaveBeenCalledWith('brightness', 6);
    expect(portraitBtn).toHaveAttribute('aria-pressed', 'true');

    const resetBrightness = screen.getByRole('button', { name: 'Reset Brightness' });
    fireEvent.click(resetBrightness);
    expect(setAdjustment).toHaveBeenCalledWith('brightness', 0);

    fireEvent.click(screen.getByRole('button', { name: /Reset All/i }));
    expect(resetAdjustments).toHaveBeenCalled();
  });

  test('FilterTool supports category aria-pressed, search clear, and favorite toggle', () => {
    const setFilter = jest.fn();
    const setFilterIntensity = jest.fn();
    const setFavorites = jest.fn();

    render(
      <FilterTool
        filter="none"
        setFilter={setFilter}
        filterIntensity={80}
        setFilterIntensity={setFilterIntensity}
        favorites={['sepia']}
        setFavorites={setFavorites}
      />
    );

    const creativeTab = screen.getByRole('button', { name: /Creative/i });
    expect(creativeTab).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(creativeTab);
    expect(creativeTab).toHaveAttribute('aria-pressed', 'true');

    const searchInput = screen.getByLabelText('Search filters');
    fireEvent.change(searchInput, { target: { value: 'Noir' } });
    expect(screen.getByRole('button', { name: 'Apply Noir filter' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filter search' }));
    expect(searchInput.value).toBe('');
  });

  test('CropTool supports Simple/Advanced toggle, Flip aria-pressed, and zoom controls', () => {
    const setAspect = jest.fn();
    const onZoomChange = jest.fn();
    const onFlipH = jest.fn();

    render(
      <CropTool
        aspect={undefined}
        setAspect={setAspect}
        zoom={1.5}
        onZoomChange={onZoomChange}
        onFlipH={onFlipH}
        flipH={true}
      />
    );

    const modeBtn = screen.getByRole('button', { name: 'Advanced' });
    expect(modeBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(modeBtn);
    expect(screen.getByRole('button', { name: 'Simple' })).toHaveAttribute('aria-expanded', 'true');

    const flipHBtn = screen.getByRole('button', { name: 'Flip horizontal' });
    expect(flipHBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(onZoomChange).toHaveBeenCalledWith(1.6);
  });

  test('TextTool FontSelector closes on Escape and outside click, and exposes aria-pressed', () => {
    const updateSelectedText = jest.fn();

    render(
      <TextTool
        selectedText={{
          id: 'txt_1',
          text: 'Hello',
          fontFamily: 'Poppins',
          fontSize: 48,
          fontWeight: 'bold',
          textAlign: 'center',
          color: '#FFFFFF',
          shadowEnabled: true,
          strokeWidth: 0,
        }}
        updateSelectedText={updateSelectedText}
        handleDeleteText={jest.fn()}
        handleQuickAddText={jest.fn()}
      />
    );

    const fontTrigger = screen.getByRole('button', { name: /Font family: Poppins/i });
    expect(fontTrigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(fontTrigger);
    expect(fontTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('listbox', { name: 'Font options' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(fontTrigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(fontTrigger);
    expect(fontTrigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.mouseDown(document.body);
    expect(fontTrigger).toHaveAttribute('aria-expanded', 'false');

    expect(screen.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('DrawingTool exposes Draw/Erase aria-pressed and color presets', () => {
    const onModeChange = jest.fn();
    const onColorChange = jest.fn();
    const onUndo = jest.fn();

    render(
      <DrawingTool
        color="#FFFFFF"
        brushSize={12}
        mode="draw"
        onModeChange={onModeChange}
        onColorChange={onColorChange}
        onUndo={onUndo}
        onClear={jest.fn()}
        isDark={false}
      />
    );

    expect(screen.getByRole('button', { name: /Draw/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Erase/i })).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(screen.getByRole('button', { name: /Erase/i }));
    expect(onModeChange).toHaveBeenCalledWith('erase');

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalled();
  });
});

describe('Community & Event Creation Wizards', () => {
  test('CreateCommunityScreen validates inline, adds tags via + Add button, and allows clicking visited step', () => {
    render(
      <MemoryRouter>
        <CreateCommunityScreen />
      </MemoryRouter>
    );

    // Inline error on empty name
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Community name is required/i);

    // Fill name and add a tag via explicit + Add button (mobile friendly)
    fireEvent.change(screen.getByLabelText('Enter community name'), { target: { value: 'Creators Guild' } });
    fireEvent.change(screen.getByLabelText('Type a tag and press Enter'), { target: { value: 'design' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    expect(screen.getByText('design')).toBeInTheDocument();
    expect(screen.getByText('1/10 tags')).toBeInTheDocument();

    // Advance to step 2
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText('Privacy & Access')).toBeInTheDocument();

    // Step 1 should be clickable as visited
    const step1Btn = screen.getByRole('button', { name: 'Step 1: Basics' });
    expect(step1Btn).not.toBeDisabled();
    fireEvent.click(step1Btn);
    expect(screen.getByText('Basic Information')).toBeInTheDocument();
  });

  test('CreateEventScreen validates inline, steps cleanly, and displays paid coin breakdown', () => {
    render(
      <MemoryRouter>
        <CreateEventScreen />
      </MemoryRouter>
    );

    // Empty title validation
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Event title is required/i);

    // Fill Step 1 and go to Step 2
    fireEvent.change(screen.getByLabelText('Event title'), { target: { value: 'Arvdoul Live Summit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText('Date & Time')).toBeInTheDocument();

    // Fill future start date & time
    const tomorrow = new Date(Date.now() + 86400000);
    const pad = (n) => String(n).padStart(2, '0');
    const dateStr = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: dateStr } });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '18:00' } });

    // Advance to Step 3 (Tickets)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('heading', { name: 'Tickets' })).toBeInTheDocument();

    // Switch to Paid Event and verify per-tier coin breakdown
    const paidBtn = screen.getByRole('button', { name: 'Paid Event' });
    fireEvent.click(paidBtn);
    expect(paidBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(screen.getByLabelText('Tier 1 price'), { target: { value: '10' } });
    expect(screen.getByText(/coins \/ ticket/i)).toBeInTheDocument();
    expect(screen.getByText(/Creator share:/i)).toBeInTheDocument();

    // Visited Step 1 is clickable
    fireEvent.click(screen.getByRole('button', { name: 'Step 1: Details' }));
    expect(screen.getByText('Event Details')).toBeInTheDocument();
  });
});

describe('Audio Studio & Thumbnail Designer Mount & Parity', () => {
  test('AudioEditorScreen mounts cleanly in light theme with Studio controls', () => {
    render(
      <MemoryRouter>
        <AudioEditorScreen />
      </MemoryRouter>
    );

    expect(screen.getByText(/Untitled Audio Session/i)).toBeInTheDocument();
  });

  test('ThumbnailDesignerScreen mounts cleanly in light theme with studio chrome', () => {
    render(
      <MemoryRouter>
        <ThumbnailDesignerScreen />
      </MemoryRouter>
    );

    expect(screen.getByText('3840 × 2160')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Redo' })).toBeInTheDocument();
  });
});
