/**
 * Git-related utility functions and configurations.
 * Centralized helpers to avoid duplication across components.
 */
import {
  Plus,
  Pencil,
  Trash2,
  HelpCircle,
  type LucideIcon,
} from 'lucide-react';
import { FILE_STATUS, FILE_STATUS_COLORS, ICON_SIZES } from '../constants';

// ============================================================================
// Types
// ============================================================================

export interface IconStyle {
  width: number;
  height: number;
}

export interface StatusConfigItem {
  Icon: LucideIcon;
  className: string;
  label: string;
  shortLabel: string;
}

// ============================================================================
// Icon Style Objects
// Centralized icon styles to avoid recreating objects on each render.
// ============================================================================
export const ICON_STYLES: Record<string, IconStyle> = {
  xs: { width: ICON_SIZES.xs, height: ICON_SIZES.xs },
  sm: { width: ICON_SIZES.sm, height: ICON_SIZES.sm },
  md: { width: ICON_SIZES.md, height: ICON_SIZES.md },
  lg: { width: ICON_SIZES.lg, height: ICON_SIZES.lg },
  xl: { width: 32, height: 32 },
  xxl: { width: 48, height: 48 },
};

// ============================================================================
// File Status Configuration
// Maps file status types to their visual representation.
// ============================================================================
export const STATUS_CONFIG: Record<string, StatusConfigItem> = {
  [FILE_STATUS.ADDED]: { 
    Icon: Plus, 
    className: FILE_STATUS_COLORS[FILE_STATUS.ADDED], 
    label: 'Added',
    shortLabel: 'A',
  },
  [FILE_STATUS.MODIFIED]: { 
    Icon: Pencil, 
    className: FILE_STATUS_COLORS[FILE_STATUS.MODIFIED], 
    label: 'Modified',
    shortLabel: 'M',
  },
  [FILE_STATUS.DELETED]: { 
    Icon: Trash2, 
    className: FILE_STATUS_COLORS[FILE_STATUS.DELETED], 
    label: 'Deleted',
    shortLabel: 'D',
  },
  [FILE_STATUS.RENAMED]: { 
    Icon: Pencil, 
    className: FILE_STATUS_COLORS[FILE_STATUS.RENAMED], 
    label: 'Renamed',
    shortLabel: 'R',
  },
  [FILE_STATUS.UNTRACKED]: { 
    Icon: HelpCircle, 
    className: FILE_STATUS_COLORS[FILE_STATUS.UNTRACKED], 
    label: 'New',
    shortLabel: '?',
  },
};
