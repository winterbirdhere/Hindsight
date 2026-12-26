import { Box, Button, IconButton, Popover, Tooltip, useMediaQuery, useTheme } from "@mui/material";
import { SettingsOutlined } from "@mui/icons-material";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { BaseAudioSettingsPanel } from "./BaseAudioSettingsPanel";
import { useAudioSettings, useAudioSettingsService } from "../../hooks/audio";
import { useModControls } from "../../hooks/mods";
import { useInspector } from "../../providers/InspectorProvider";
import { preventPointerFocus } from "../../utils/focus";
import { FULL_MAP_MOD_ICONS } from "../../../assets/full-map-mod-icons";
import { REWIND_COLORS } from "../../styles/tokens";
import { AudioIcon, AudioMutedIcon } from "./icons";
import { useUpdates } from "../../hooks/updates";
import { UpdateDot } from "../settings/UpdateDot";

export const centerUp = {
  anchorOrigin: {
    vertical: "top" as const,
    horizontal: "center" as const,
  },
  transformOrigin: {
    vertical: "bottom" as const,
    horizontal: "center" as const,
  },
};

/** Shared 28 px icon-button look for the transport row (matches the step, speed and text buttons). */
export const dockIconButton = {
  width: 28,
  height: 28,
  p: 0,
  borderRadius: "6px",
  color: REWIND_COLORS.textBright,
  "&:hover": { color: REWIND_COLORS.white, backgroundColor: "rgba(255,255,255,0.07)" },
  "&.Mui-disabled": { color: REWIND_COLORS.textQuaternary },
} as const;

/**
 * The dock's text actions (Analysis, Settings): a 16 px Material icon, 6 px before the label.
 * The icon is quieter than the label until hover; a disabled button greys both alike.
 */
export const dockTextButton = {
  minHeight: 28,
  height: 28,
  minWidth: 0,
  px: "8px",
  borderRadius: "6px",
  fontSize: 13,
  fontWeight: 400,
  color: REWIND_COLORS.textBright,
  "&:hover": { color: REWIND_COLORS.white, backgroundColor: "rgba(255,255,255,0.07)" },
  "&.Mui-disabled": { color: REWIND_COLORS.textQuaternary },
  "& .MuiButton-startIcon": {
    m: 0,
    color: REWIND_COLORS.textSecondary,
    "& svg": { fontSize: 16 },
  },
  "&:hover .MuiButton-startIcon": { color: REWIND_COLORS.white },
  "&.Mui-disabled .MuiButton-startIcon": { color: "inherit" },
};

/** A side-by-side comparison adds the stepper and view switch to the normal transport. */
export const CompactComparisonDock = createContext(false);

export function useDockLabelsHidden(): boolean {
  const compact = useContext(CompactComparisonDock);
  const narrow = useMediaQuery(useTheme().breakpoints.down("md"));
  return compact || narrow;
}

/** Keep the gap on the label so a hidden label consumes no space. */
export function DockButtonLabel({ children }: { children: ReactNode }) {
  const compact = useContext(CompactComparisonDock);
  if (compact) return null;
  return (
    <Box component="span" sx={{ display: { xs: "none", md: "inline" }, ml: "6px" }}>
      {children}
    </Box>
  );
}

/** The open mode's button (Settings): a quiet filled state, never a box around a box. */
export const dockActiveButton = {
  color: REWIND_COLORS.textPrimary,
  backgroundColor: "rgba(255,255,255,0.12)",
  boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.14)",
  // Keep the filled state on hover; only the text brightens.
  "&:hover": { color: "#fff", backgroundColor: "rgba(255,255,255,0.12)" },
} as const;

export function AudioButton() {
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const { volume, muted } = useAudioSettings();
  const service = useAudioSettingsService();

  return (
    <>
      <Tooltip title={muted ? "Audio muted" : "Audio settings"}>
        <IconButton
          size="small"
          aria-label="Audio settings"
          onMouseDown={preventPointerFocus}
          onClick={(event) => setAnchorEl(event.currentTarget)}
          sx={dockIconButton}
        >
          {muted ? <AudioMutedIcon /> : <AudioIcon />}
        </IconButton>
      </Tooltip>
      <Popover open={Boolean(anchorEl)} anchorEl={anchorEl} onClose={() => setAnchorEl(null)} {...centerUp}>
        <Box width={280}>
          <BaseAudioSettingsPanel
            muted={muted}
            master={volume.master}
            music={volume.music}
            effects={volume.effects}
            onMutedChange={(value) => service.setMuted(value)}
            onMasterChange={(value) => service.setMasterVolume(value)}
            onMusicChange={(value) => service.setMusicVolume(value)}
            onEffectsChange={(value) => service.setEffectsVolume(value)}
          />
        </Box>
      </Popover>
    </>
  );
}

export function HiddenButton() {
  const { setHidden, hidden, hasFlashlight, flashlight, setFlashlight } = useModControls();
  const handleClick = useCallback(() => setHidden(!hidden), [hidden, setHidden]);

  return (
    <>
      {hasFlashlight && (
        <Tooltip title={flashlight ? "Flashlight on" : "Flashlight off"}>
          <IconButton
            size="small"
            aria-label="Toggle Flashlight visualization"
            aria-pressed={flashlight}
            onMouseDown={preventPointerFocus}
            onClick={() => setFlashlight(!flashlight)}
            sx={{ ...dockIconButton, width: 36 }}
          >
            <Box
              component="img"
              src={FULL_MAP_MOD_ICONS.FLASH_LIGHT}
              alt=""
              aria-hidden="true"
              sx={{
                width: 30,
                height: "auto",
                display: "block",
                opacity: flashlight ? 1 : 0.7,
                filter: flashlight ? "none" : "grayscale(0.6) brightness(0.95)",
              }}
            />
          </IconButton>
        </Tooltip>
      )}
      <Tooltip title={hidden ? "Hidden on (F)" : "Hidden off (F)"}>
        <IconButton
          size="small"
          aria-label="Toggle Hidden visualization"
          aria-pressed={hidden}
          onMouseDown={preventPointerFocus}
          onClick={handleClick}
          // The mod icon is wider than it is tall: a wider button (same 28 px row height) keeps it uncropped.
          sx={{ ...dockIconButton, width: 36 }}
        >
          <Box
            component="img"
            src={FULL_MAP_MOD_ICONS.HIDDEN}
            alt=""
            aria-hidden="true"
            sx={{
              width: 30,
              height: "auto",
              display: "block",
              opacity: hidden ? 1 : 0.7,
              filter: hidden ? "none" : "grayscale(0.6) brightness(0.95)",
            }}
          />
        </IconButton>
      </Tooltip>
    </>
  );
}

/**
 * Settings: shows Settings in the inspector, or returns to the incidents. It is off while a clip is exporting.
 * A dot marks a newer version of Hindsight until the player has seen it in Settings → General.
 */
export function SettingsButton() {
  const { mode, locked, toggleSettings } = useInspector();
  const open = mode === "settings";
  const labelHidden = useDockLabelsHidden();
  const { unseen, availableVersion } = useUpdates();
  return (
    <Button
      size="small"
      aria-label="Settings"
      // The label is its own explanation; with only the icon showing, the title is.
      title={unseen ? `Hindsight ${availableVersion} is available` : labelHidden ? "Settings" : undefined}
      startIcon={<SettingsOutlined />}
      disabled={locked}
      onClick={toggleSettings}
      onMouseDown={preventPointerFocus}
      aria-pressed={open}
      sx={{ ...dockTextButton, ...(open ? dockActiveButton : {}) }}
    >
      {/* On the upper right corner of the 16 px icon, which starts 8 px in. */}
      {unseen && <UpdateDot top={4} left={20} />}
      <DockButtonLabel>Settings</DockButtonLabel>
    </Button>
  );
}
