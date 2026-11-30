"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import type {
  PresentationSlide,
  SavedViewport,
  PresentationExcalidrawAdapter,
} from "@/lib/presentation/presentationTypes";
import { getPresentationFrames } from "@/lib/presentation/getPresentationFrames";
import {
  clampSlideIndex,
  captureViewport,
  findFrameById,
} from "@/lib/presentation/presentationNavigation";
import { usePresentationKeyboard } from "./usePresentationKeyboard";
import { usePresentationTouch } from "./usePresentationTouch";

interface UsePresentationProps {
  adapter: PresentationExcalidrawAdapter | null;
  customSlideOrder?: string[];
  onEmptyPresentation?: (message: string) => void;
}

export function usePresentation({
  adapter,
  customSlideOrder,
  onEmptyPresentation,
}: UsePresentationProps) {
  const [isPresenting, setIsPresenting] = useState<boolean>(false);
  const [currentSlideIndex, setCurrentSlideIndex] = useState<number>(0);
  const [slides, setSlides] = useState<PresentationSlide[]>([]);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  // Store viewport state before entering presentation mode to restore upon exit
  const savedViewportRef = useRef<SavedViewport | null>(null);

  /**
   * Exits presentation mode:
   * 1. Restores saved viewport
   * 2. Resets presentation state
   */
  const exitPresentation = useCallback(() => {
    setIsPresenting(false);

    if (adapter && savedViewportRef.current) {
      adapter.restoreViewport(savedViewportRef.current);
      savedViewportRef.current = null;
    }

    // Exit fullscreen if browser is in fullscreen
    if (typeof document !== "undefined" && document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, [adapter]);

  /**
   * Navigates Excalidraw viewport to the frame corresponding to the slide index.
   */
  const goToSlide = useCallback(
    (index: number, animate: boolean = false) => {
      if (!adapter || slides.length === 0) return;

      const clamped = clampSlideIndex(index, slides.length);
      const targetSlide = slides[clamped];

      // Verify frame still exists in scene
      const elements = adapter.getElements();
      const frameEl = findFrameById(elements, targetSlide.frameId);

      if (!frameEl) {
        // Frame disappeared; refresh slides dynamically
        const freshSlides = getPresentationFrames(elements, customSlideOrder);
        if (freshSlides.length === 0) {
          exitPresentation();
          return;
        }
        setSlides(freshSlides);
        const safeIndex = clampSlideIndex(clamped, freshSlides.length);
        setCurrentSlideIndex(safeIndex);
        adapter.focusFrame(freshSlides[safeIndex].frameId, animate);
        return;
      }

      setCurrentSlideIndex(clamped);
      adapter.focusFrame(targetSlide.frameId, animate);
    },
    [adapter, slides, customSlideOrder, exitPresentation]
  );

  const nextSlide = useCallback(() => {
    if (currentSlideIndex < slides.length - 1) {
      goToSlide(currentSlideIndex + 1);
    }
  }, [currentSlideIndex, slides.length, goToSlide]);

  const previousSlide = useCallback(() => {
    if (currentSlideIndex > 0) {
      goToSlide(currentSlideIndex - 1);
    }
  }, [currentSlideIndex, goToSlide]);

  const firstSlide = useCallback(() => {
    goToSlide(0);
  }, [goToSlide]);

  const lastSlide = useCallback(() => {
    if (slides.length > 0) {
      goToSlide(slides.length - 1);
    }
  }, [slides.length, goToSlide]);

  /**
   * Starts presentation mode:
   * 1. Inspect elements and compute presentation frames using custom order if set
   * 2. If 0 frames, inform user and cancel
   * 3. Capture current viewport
   * 4. Focus initial slide (or slide 0) and activate presentation state
   * 5. Enter fullscreen if requested
   */
  const startPresentation = useCallback(
    (
      target?:
        | string
        | {
            slideId?: string;
            fullscreen?: boolean;
            containerElement?: HTMLElement | null;
          },
      fullscreenOption?: boolean
    ) => {
      if (!adapter) return;

      const slideId = typeof target === "string" ? target : target?.slideId;
      const shouldFullscreen =
        typeof target === "object" && target?.fullscreen !== undefined
          ? Boolean(target.fullscreen)
          : fullscreenOption !== undefined
          ? Boolean(fullscreenOption)
          : true;
      const containerEl =
        typeof target === "object" ? target?.containerElement : null;

      const elements = adapter.getElements();
      const discoveredSlides = getPresentationFrames(elements, customSlideOrder);

      if (discoveredSlides.length === 0) {
        onEmptyPresentation?.(
          "Create at least one frame before starting a presentation."
        );
        return;
      }

      // Enter fullscreen if requested and document is available
      if (shouldFullscreen && typeof document !== "undefined") {
        const targetElement = containerEl || document.documentElement;
        if (!document.fullscreenElement && targetElement?.requestFullscreen) {
          targetElement.requestFullscreen?.().catch((err) => {
            console.warn("Fullscreen request error:", err);
          });
        }
      }

      // Save current viewport
      const appState = adapter.getAppState();
      savedViewportRef.current = captureViewport(appState);

      setSlides(discoveredSlides);
      let startIndex = 0;
      if (slideId) {
        const foundIdx = discoveredSlides.findIndex(
          (s) => s.frameId === slideId
        );
        if (foundIdx !== -1) {
          startIndex = foundIdx;
        }
      }
      setCurrentSlideIndex(startIndex);
      setIsPresenting(true);

      // Initial transition to starting slide
      adapter.focusFrame(discoveredSlides[startIndex].frameId, false);
    },
    [adapter, customSlideOrder, onEmptyPresentation]
  );

  /**
   * Toggle fullscreen standard browser API
   */
  const toggleFullscreen = useCallback(async (containerElement?: HTMLElement | null) => {
    if (typeof document === "undefined") return;

    if (!document.fullscreenElement) {
      try {
        const target = containerElement || document.documentElement;
        await target.requestFullscreen();
        setIsFullscreen(true);
      } catch (err) {
        console.warn("Fullscreen request error:", err);
      }
    } else {
      try {
        await document.exitFullscreen();
        setIsFullscreen(false);
      } catch (err) {
        console.warn("Exit fullscreen error:", err);
      }
    }
  }, []);

  // Monitor document fullscreen changes
  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, []);

  // Re-focus current slide when viewport size or fullscreen state changes
  useEffect(() => {
    if (!isPresenting || !adapter || slides.length === 0) return;

    const handleViewportChange = () => {
      // Short delay for browser and canvas layout to settle in fullscreen/resized window
      setTimeout(() => {
        const slide = slides[currentSlideIndex];
        if (slide) {
          adapter.focusFrame(slide.frameId, false);
        }
      }, 60);
    };

    window.addEventListener("resize", handleViewportChange);
    document.addEventListener("fullscreenchange", handleViewportChange);

    return () => {
      window.removeEventListener("resize", handleViewportChange);
      document.removeEventListener("fullscreenchange", handleViewportChange);
    };
  }, [isPresenting, adapter, slides, currentSlideIndex]);

  // Attach keyboard shortcuts
  usePresentationKeyboard({
    isPresenting,
    onNext: nextSlide,
    onPrevious: previousSlide,
    onFirst: firstSlide,
    onLast: lastSlide,
    onExit: exitPresentation,
    onToggleFullscreen: () => toggleFullscreen(),
  });

  // Attach touch gestures
  usePresentationTouch({
    isPresenting,
    onNext: nextSlide,
    onPrevious: previousSlide,
  });

  return {
    isPresenting,
    currentSlideIndex,
    slides,
    currentSlide: slides[currentSlideIndex] || null,
    totalSlides: slides.length,
    isFullscreen,
    startPresentation,
    exitPresentation,
    nextSlide,
    previousSlide,
    firstSlide,
    lastSlide,
    goToSlide,
    toggleFullscreen,
    setSlides,
  };
}
