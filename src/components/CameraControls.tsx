import {
  CameraControls as DreiCameraControls,
  CameraControlsImpl,
} from "@react-three/drei";
import { useCameraSmoothing, useInvertCameraY } from "leva-controls/Settings";
import { useEffect, useRef } from "react";
import { Box3, Vector3 } from "three";

const { ACTION } = CameraControlsImpl;

// Keep the orbit pivot at or above floor level, so panning and rotation stay
// anchored to the scene instead of a point floating below the ground.
const FLOOR_BOUNDARY = new Box3(
  new Vector3(-Infinity, 0, -Infinity),
  new Vector3(Infinity, Infinity, Infinity)
);

const _cameraPosition = new Vector3();
const _cameraDirection = new Vector3();

// Re-anchor the orbit pivot to the floor point at the center of the view, so
// every gesture rotates, pans, and zooms around what is actually being looked
// at, no matter where previous gestures left the target. setOrbitPoint keeps
// the camera pose unchanged, so this is invisible until the drag moves.
function reanchorOrbitPivot(controls: CameraControlsImpl) {
  controls.camera.getWorldPosition(_cameraPosition);
  controls.camera.getWorldDirection(_cameraDirection);
  const t = -_cameraPosition.y / _cameraDirection.y;
  // Grazing, upward, or point-blank view: keep the current pivot
  if (_cameraDirection.y >= -1e-4 || t < 0.1) return;
  _cameraPosition.addScaledVector(_cameraDirection, t);
  controls.setOrbitPoint(_cameraPosition.x, _cameraPosition.y, _cameraPosition.z);
}

export function CameraControls() {
  const controlsRef = useRef<CameraControlsImpl>(null);
  const invertCameraY = useInvertCameraY();
  const cameraSmoothing = useCameraSmoothing();

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;

    controls.setBoundary(FLOOR_BOUNDARY);
    controls.mouseButtons.middle = ACTION.DOLLY;
    controls.mouseButtons.right = ACTION.ROTATE;
    controls.mouseButtons.wheel = ACTION.DOLLY;
    controls.touches.one = ACTION.TOUCH_SCREEN_PAN;
    controls.touches.two = ACTION.TOUCH_DOLLY_ROTATE;
    controls.touches.three = ACTION.TOUCH_TRUCK;

    // Holding ctrl turns left-drag into dolly. The mapping is only read at
    // pointerdown, so swapping it on key events is enough; an active drag
    // keeps the action it started with.
    const syncLeftAction = (ctrl: boolean) => {
      controls.mouseButtons.left = ctrl ? ACTION.DOLLY : ACTION.SCREEN_PAN;
    };
    const onKey = (event: KeyboardEvent) => syncLeftAction(event.ctrlKey);
    const onBlur = () => syncLeftAction(false);
    syncLeftAction(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  return (
    <DreiCameraControls
      ref={controlsRef}
      makeDefault
      onControlStart={() => {
        if (controlsRef.current) reanchorOrbitPivot(controlsRef.current);
      }}
      minPolarAngle={0}
      maxPolarAngle={Math.PI / 2.1}
      polarRotateSpeed={invertCameraY ? -1 : 1}
      dollyToCursor
      smoothTime={cameraSmoothing ? 0.8 : 0.05}
      draggingSmoothTime={cameraSmoothing ? 0.4 : 0}
    />
  );
}
