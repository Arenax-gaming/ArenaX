'use client';

import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { cn } from '@/lib/utils';
import { useReducedMotion } from '@/hooks/useReducedMotion';

type Placement = 'top' | 'bottom' | 'left' | 'right';

interface PopoverContextValue {
  open: boolean;
  setOpen: (v: boolean) => void;
  placement: Placement;
}

const PopoverContext = createContext<PopoverContextValue | null>(null);

function usePopoverContext() {
  const ctx = useContext(PopoverContext);
  if (!ctx) throw new Error('Popover compound components must be used inside <Popover>');
  return ctx;
}

export interface PopoverProps {
  children: React.ReactNode;
  placement?: Placement;
  /** If true, the popover is controlled externally. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function Popover({ children, placement = 'bottom', open: openProp, onOpenChange }: PopoverProps) {
  const [openInternal, setOpenInternal] = useState(false);
  const isControlled = openProp !== undefined;
  const open = isControlled ? openProp : openInternal;

  const setOpen = (v: boolean) => {
    if (!isControlled) setOpenInternal(v);
    onOpenChange?.(v);
  };

  return (
    <PopoverContext.Provider value={{ open, setOpen, placement }}>
      <span className="relative inline-flex">{children}</span>
    </PopoverContext.Provider>
  );
}

export interface PopoverTriggerProps extends React.HTMLAttributes<HTMLSpanElement> {
  children: React.ReactNode;
  /** Render the trigger behaviour on a child element (Radix Slot pattern). */
  asChild?: boolean;
}

export function PopoverTrigger({ children, onClick, asChild = false, ...props }: PopoverTriggerProps) {
  const { open, setOpen } = usePopoverContext();
  const triggerProps = {
    role: "button" as const,
    tabIndex: 0,
    "aria-expanded": open,
    onClick: (e: React.MouseEvent<Element>) => {
      setOpen(!open);
      onClick?.(e as React.MouseEvent<HTMLSpanElement>);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setOpen(!open);
      }
    },
    ...props,
  };

  if (asChild && React.isValidElement(children)) {
    return React.cloneElement(children, triggerProps as object);
  }

  return (
    <span {...triggerProps}>
      {children}
    </span>
  );
}

const PLACEMENT_CLASSES: Record<Placement, string> = {
  top: 'bottom-full left-1/2 -translate-x-1/2 mb-2',
  bottom: 'top-full left-1/2 -translate-x-1/2 mt-2',
  left: 'right-full top-1/2 -translate-y-1/2 mr-2',
  right: 'left-full top-1/2 -translate-y-1/2 ml-2',
};

export interface PopoverContentProps {
  children: React.ReactNode;
  className?: string;
}

export function PopoverContent({ children, className }: PopoverContentProps) {
  const { open, setOpen, placement } = usePopoverContext();
  const prefersReducedMotion = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open, setOpen]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={ref}
          role="dialog"
          aria-modal="false"
          initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}
          animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
          exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}
          transition={{ duration: 0.15 }}
          className={cn(
            'absolute z-50 min-w-[12rem] rounded-lg border border-gray-700 bg-gray-800 p-3 shadow-xl',
            PLACEMENT_CLASSES[placement],
            className,
          )}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
