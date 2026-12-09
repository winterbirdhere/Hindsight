import { Box } from "@mui/material";
import { useState, type CSSProperties } from "react";
import { DEFAULT_FULL_MAP_DIM } from "../../services/common/beatmap-background";
import { cssUrl, fullMapArtBrightness } from "./full-map-art";

const fallbackRatio = 16 / 9;
const edgeX = "linear-gradient(to right, transparent, #000 5%, #000 95%, transparent)";
const edgeY = "linear-gradient(to bottom, #000 90%, transparent)";
const colourMask = "linear-gradient(to bottom, #000 var(--fade-a), transparent var(--fade-b))";
const backdropStyle = {
  position: "absolute",
  inset: 0,
  zIndex: 0,
  overflow: "hidden",
  pointerEvents: "none",
  containerType: "size",
  backgroundColor: "#0c0d10",
  "& > i": {
    position: "absolute",
    top: 0,
    left: "50%",
    translate: "-50% 0",
    width: "min(100cqw, 100cqh * var(--art-ratio))",
    aspectRatio: "var(--art-ratio)",
    backgroundPosition: "0 0",
    backgroundSize: "100% 100%",
    maskComposite: "intersect",
    backgroundRepeat: "no-repeat",
  },
  '& [data-art="lower"]': {
    filter: "brightness(var(--dim-lower)) saturate(1.25)",
    maskImage: [edgeX, edgeY].join(", "),
  },
  '& [data-art="colour"]': {
    filter: "brightness(var(--dim-colour)) saturate(1.25)",
    maskImage: [edgeX, edgeY, colourMask].join(", "),
  },
  "&::after": {
    content: '""',
    position: "absolute",
    inset: 0,
    background: "linear-gradient(180deg, rgba(12,13,16,0) var(--dark-a), rgba(12,13,16,0.2) var(--dark-b), rgba(12,13,16,0.32) 100%)",
  },
} as const;

interface BackdropProps {
  url?: string;
  scale?: number;
  dim?: number;
}

function BackdropImage({ url, scale = 1, dim = DEFAULT_FULL_MAP_DIM }: BackdropProps) {
  const [failed, setFailed] = useState(false);
  const [loadedRatio, setLoadedRatio] = useState<number>();
  const { colour, lower } = fullMapArtBrightness(dim);
  const showImage = url && colour > 0 && !failed;
  const imageStyle = showImage && loadedRatio !== undefined ? { backgroundImage: cssUrl(url) } : undefined;
  const scaled = (pixels: number) => Number((pixels * scale).toFixed(1)) + "px";
  return (
    <Box
      aria-hidden="true"
      data-testid="full-map-backdrop"
      sx={backdropStyle}
      style={{
        "--fade-a": scaled(150),
        "--fade-b": scaled(300),
        "--dark-a": scaled(210),
        "--dark-b": scaled(340),
        "--dim-lower": lower,
        "--dim-colour": colour,
        "--art-ratio": (loadedRatio ?? fallbackRatio).toFixed(4),
      } as CSSProperties}
    >
      {showImage && (
        <img
          hidden
          alt=""
          src={url}
          data-testid="full-map-art-probe"
          onLoad={event => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            setLoadedRatio(naturalWidth && naturalHeight ? naturalWidth / naturalHeight : fallbackRatio);
          }}
          onError={() => setFailed(true)}
        />
      )}
      {imageStyle && (
        <>
          <i data-art="lower" style={imageStyle} />
          <i data-art="colour" style={imageStyle} />
        </>
      )}
    </Box>
  );
}

export function FullMapBackdrop(props: BackdropProps) {
  // A new URL starts with a fresh image probe, even when the previous one failed or is still loading.
  return <BackdropImage key={props.url} {...props} />;
}
