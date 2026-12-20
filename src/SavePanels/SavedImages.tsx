import React, { useRef, useState, useEffect, useMemo } from "react";
import { Button, Checkbox, Spinner } from "@blueprintjs/core";
import { Download, Trash, Play, Media, Record, Redo } from "@blueprintjs/icons";
import {
  deleteImages,
  downloadBlob,
  extensionForMimeType,
  getImageArray,
  humanFileSize,
} from "../Utils/VideoStorageUtils";
import JSZip from "jszip";
import {
  CapturedFrame,
  MainPanel,
  RecordingMode,
  RecordingStatus,
  SaveImageMetadata,
} from "../Types";
import { uniqueId } from "lodash";
export function SavedImages(
  props: SaveImageMetadata & {
    reloadSavedMedia: () => void;
    setImagesToShow: (images: CapturedFrame[]) => void;
    setRestoreResolution: (value: { width: number; height: number }) => void;
    setRecordingMode: (value: RecordingMode) => void;
    setCapturedFrames: (value: CapturedFrame[]) => void;
    setRecordingStatus: (value: RecordingStatus) => void;
    setMainPanel: (value: MainPanel) => void;
  }
): JSX.Element {
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  const handleDownload = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const images = await getImageArray(props.saveUuid);
    const zip = new JSZip();

    const imageZip = zip.folder("images");
    const digits = String(images.length).length;
    images.forEach((img, index) => {
      const ext = extensionForMimeType(img.image.type || "image/webp");
      // Zero-padded so the frames sort correctly in file browsers / ffmpeg
      imageZip.file(`frame${String(index).padStart(digits, "0")}.${ext}`, img.image);
    });

    // Images are already compressed; STORE avoids burning CPU re-compressing
    const content = await zip.generateAsync({ type: "blob", compression: "STORE" });
    downloadBlob(content, "images.zip");
  };

  const handleDelete = async (event: React.MouseEvent<HTMLButtonElement>) => {
    setIsDeleting(true);
    await deleteImages(props.saveUuid);
    setIsDeleting(false);
    props.reloadSavedMedia();
  };

  const handlePlay = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const images = await getImageArray(props.saveUuid);
    props.setImagesToShow(images);
  };

  const handleRestore = async () => {
    const images = await getImageArray(props.saveUuid);
    const mode = images[0].type.mode;

    props.setMainPanel("camera");
    props.setRecordingStatus("Paused");
    props.setRecordingMode(mode);
    props.setCapturedFrames(images);
    // Applied once the camera is running (waits for permission if needed)
    if (props.width && props.height) {
      props.setRestoreResolution({ width: props.width, height: props.height });
    }
  };

  const date = new Date(props.timestamp).toLocaleDateString("en-US");
  const time = new Date(props.timestamp).toLocaleTimeString("en-US");

  if (isDeleting) {
    // TODO: CSS THIS
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          padding: "4px",
          margin: "6px",
          justifyContent: "space-between",
          backgroundColor: "lightgrey",
          borderRadius: "3px",
          boxShadow: "0 3px 10px rgb(0 0 0 / .2)",
        }}
      >
        <Spinner size={16} />
      </div>
    );
  }

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        padding: "4px",
        margin: "6px",
        justifyContent: "space-between",
        backgroundColor: "lightgrey",
        borderRadius: "3px",
      }}
    >
      <div>
        <img
          style={{ borderRadius: "3px" }}
          id="myImage"
          src={props.previewImage}
          alt="Image from String"
        />
      </div>
      <div>
        <div>{date}</div>
        <div>{time}</div>
      </div>
      <div>{humanFileSize(props.size)}</div>
      <Button large={true} icon={<Media />} onClick={handlePlay} />
      <Button large={true} icon={<Redo />} onClick={handleRestore} />
      <Button large={true} icon={<Download />} onClick={handleDownload} />
      <Button large={true} icon={<Trash />} onClick={handleDelete} />
    </div>
  );
}
