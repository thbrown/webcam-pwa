import React, { useEffect, useState } from "react";

/** Object URL for a Blob that is revoked when the Blob changes or on unmount. */
export const useObjectUrl = (blob: Blob | undefined): string | undefined => {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) {
      setUrl(undefined);
      return;
    }
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);
  return url;
};

export function VideoPlayer(props: {
  video: Blob;
  style?: React.CSSProperties;
}): JSX.Element {
  const url = useObjectUrl(props.video);
  if (!url) return null;
  return (
    <video src={url} style={props.style} controls autoPlay loop playsInline />
  );
}

export function BlobImage(
  props: { image: Blob } & Omit<
    React.ImgHTMLAttributes<HTMLImageElement>,
    "src"
  >
): JSX.Element {
  const { image, ...rest } = props;
  const url = useObjectUrl(image);
  if (!url) return null;
  return <img src={url} {...rest} />;
}
