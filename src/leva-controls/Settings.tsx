import { atom, useAtom, useAtomValue } from "jotai";
import { useControls } from "leva";

const invertCameraYAtom = atom(false);
const cameraSmoothingAtom = atom(false);

export const useInvertCameraY = () => useAtomValue(invertCameraYAtom);

export const useCameraSmoothing = () => useAtomValue(cameraSmoothingAtom);

export function Settings() {
  const [invertCameraY, setInvertCameraY] = useAtom(invertCameraYAtom);
  const [cameraSmoothing, setCameraSmoothing] = useAtom(cameraSmoothingAtom);
  useControls(
    "Settings",
    () => ({
      invertCameraY: {
        label: "Invert camera Y",
        value: invertCameraY,
        onChange: setInvertCameraY,
      },
      cameraSmoothing: {
        label: "Camera smoothing",
        value: cameraSmoothing,
        onChange: setCameraSmoothing,
      },
    }),
    [invertCameraY, cameraSmoothing]
  );
  return null;
}
