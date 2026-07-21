import {
  CameraControls as DreiCameraControls,
  CameraControlsImpl,
} from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { useCameraSmoothing, useInvertCameraY } from "leva-controls/Settings";
import { useEffect, useRef } from "react";
import {
  Camera,
  Object3D,
  Plane,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
} from "three";

const { ACTION } = CameraControlsImpl;

// How low the camera itself may go. Constraining the camera rather than the
// pivot matters: the camera flies `radius * cos(phi)` above the pivot, so
// pinning the pivot to the floor instead would impose a minimum height that
// grows the further out you are.
const MIN_CAMERA_HEIGHT = 0;

// Gesture speeds, all as a fraction of the distance to the pivot so they feel
// the same whether we are looking at the whole map or a single robot.
const WHEEL_MOVE_SPEED = 0.0015; // per unit of wheel delta
const WHEEL_TRUCK_SPEED = 0.0015; // per unit of wheel delta, sideways
const DRAG_MOVE_SPEED = 0.004; // per pixel
const DRAG_ELEVATE_SPEED = 0.003; // per pixel

const GROUND_PLANE = new Plane(new Vector3(0, 1, 0), 0);

const _position = new Vector3();
const _target = new Vector3();
const _direction = new Vector3();
const _ground = new Vector3();

function isVisible(object: Object3D) {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (!o.visible) return false;
  }
  return true;
}

const pivotDistance = (controls: CameraControlsImpl) =>
  controls.getPosition(_position).distanceTo(controls.getTarget(_target));

// Fly the whole rig along the direction the camera faces. The pivot travels
// with the camera, so the step size stays constant instead of collapsing as we
// close in on something — the reason plain dollying stalls near objects.
function moveAlongView(controls: CameraControlsImpl, amount: number) {
  const distance = pivotDistance(controls);
  if (!distance) return;
  controls.camera.getWorldDirection(_direction);
  _direction.multiplyScalar(amount * distance);
  // Drop the vertical part of the step once we are on the floor, but keep the
  // horizontal part, so flying into the ground slides along it rather than
  // stopping dead.
  const overshoot =
    controls.camera.position.y + _direction.y - MIN_CAMERA_HEIGHT;
  if (overshoot < 0) _direction.y -= overshoot;
  controls.getTarget(_target).add(_direction);
  controls.moveTo(_target.x, _target.y, _target.z, true);
}

// Pivot around whatever the cursor is over, so rotation turns about something
// visible rather than wherever earlier gestures happened to leave the target.
// setOrbitPoint leaves the camera pose alone, so this is invisible until the
// gesture actually moves.
function reanchorOrbitPivot(
  controls: CameraControlsImpl,
  scene: Scene,
  raycaster: Raycaster,
  pointer: Vector2,
  camera: Camera
) {
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster
    .intersectObjects(scene.children, true)
    .find((intersection) => isVisible(intersection.object));

  // The floor mesh only covers the map and the helper grid sits below it, so
  // intersect the ground plane itself as well and keep whichever comes first.
  const ground = raycaster.ray.intersectPlane(GROUND_PLANE, _ground);
  const groundDistance = ground
    ? raycaster.ray.origin.distanceTo(ground)
    : Infinity;
  const point = hit && hit.distance <= groundDistance ? hit.point : ground;

  if (point) {
    controls.setOrbitPoint(point.x, point.y, point.z);
    return;
  }

  // Looking above the horizon at nothing, so fall back to the view centre.
  camera.getWorldPosition(_position);
  camera.getWorldDirection(_direction);
  const toFloor = -_position.y / _direction.y;
  // Grazing, upward, or point-blank view: keep the current pivot
  if (_direction.y >= -1e-4 || toFloor < 0.1) return;
  _position.addScaledVector(_direction, toFloor);
  controls.setOrbitPoint(_position.x, _position.y, _position.z);
}

export function CameraControls() {
  const controlsRef = useRef<CameraControlsImpl>(null);
  const invertCameraY = useInvertCameraY();
  const cameraSmoothing = useCameraSmoothing();
  const scene = useThree((state) => state.scene);
  const raycaster = useThree((state) => state.raycaster);
  const pointer = useThree((state) => state.pointer);
  const camera = useThree((state) => state.camera);
  const domElement = useThree((state) => state.gl.domElement);
  const invalidate = useThree((state) => state.invalidate);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;

    controls.mouseButtons.right = ACTION.ROTATE;
    // Nothing dollies. The wheel, the middle button and the ctrl/shift drags
    // all fly the camera instead, via the handlers below.
    controls.mouseButtons.middle = ACTION.NONE;
    controls.mouseButtons.wheel = ACTION.NONE;
    controls.touches.one = ACTION.TOUCH_SCREEN_PAN;
    controls.touches.two = ACTION.TOUCH_DOLLY_ROTATE;
    controls.touches.three = ACTION.TOUCH_TRUCK;

    // What the left button does depends on the modifier held. camera-controls
    // only reads the mapping at pointerdown, so syncing it on key events is
    // enough; a drag already under way keeps the action it started with.
    const syncLeftButton = (event: KeyboardEvent) => {
      controls.mouseButtons.left =
        event.ctrlKey || event.shiftKey
          ? ACTION.NONE // ours, see onPointerDown
          : event.altKey
          ? ACTION.ROTATE
          : ACTION.SCREEN_PAN;
    };
    const resetLeftButton = () => {
      controls.mouseButtons.left = ACTION.SCREEN_PAN;
    };
    resetLeftButton();

    let dragMode: "move" | "elevate" | undefined;
    let lastY = 0;

    const onPointerMove = (event: PointerEvent) => {
      const delta = event.clientY - lastY;
      lastY = event.clientY;
      if (dragMode === "move") {
        moveAlongView(controls, -delta * DRAG_MOVE_SPEED);
      } else {
        // elevate() shifts the pivot vertically and the camera rides along, so
        // clamping the height against the camera keeps ground level reachable
        // however far out the pivot happens to be.
        const height = -delta * DRAG_ELEVATE_SPEED * pivotDistance(controls);
        controls.elevate(
          Math.max(height, MIN_CAMERA_HEIGHT - controls.camera.position.y),
          true
        );
      }
      invalidate();
    };

    const endDrag = () => {
      dragMode = undefined;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endDrag);
    };

    const onPointerDown = (event: PointerEvent) => {
      const mode =
        event.button === 1 || (event.button === 0 && event.ctrlKey)
          ? "move"
          : event.button === 0 && event.shiftKey
          ? "elevate"
          : undefined;
      if (!mode) return;
      // Keep camera-controls out of a gesture we are driving ourselves.
      event.preventDefault();
      event.stopImmediatePropagation();
      dragMode = mode;
      lastY = event.clientY;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", endDrag);
    };

    const onWheel = (event: WheelEvent) => {
      // Pre-empts camera-controls, which force-zooms whenever ctrlKey is set
      // (a trackpad pinch), and stops ctrl+wheel from zooming the page.
      event.preventDefault();
      event.stopImmediatePropagation();
      // Mice tend to report lines, trackpads report pixels.
      const scale = event.deltaMode === 1 ? 16 : 1;
      moveAlongView(controls, -event.deltaY * scale * WHEEL_MOVE_SPEED);
      if (event.deltaX) {
        const sideways =
          event.deltaX * scale * WHEEL_TRUCK_SPEED * pivotDistance(controls);
        controls.truck(sideways, 0, true);
      }
      invalidate();
    };

    window.addEventListener("keydown", syncLeftButton);
    window.addEventListener("keyup", syncLeftButton);
    window.addEventListener("blur", resetLeftButton);
    domElement.addEventListener("pointerdown", onPointerDown, true);
    domElement.addEventListener("wheel", onWheel, {
      capture: true,
      passive: false,
    });
    return () => {
      endDrag();
      window.removeEventListener("keydown", syncLeftButton);
      window.removeEventListener("keyup", syncLeftButton);
      window.removeEventListener("blur", resetLeftButton);
      domElement.removeEventListener("pointerdown", onPointerDown, true);
      domElement.removeEventListener("wheel", onWheel, true);
    };
  }, [domElement, invalidate]);

  return (
    <DreiCameraControls
      ref={controlsRef}
      makeDefault
      onControlStart={() => {
        const controls = controlsRef.current;
        if (controls) {
          reanchorOrbitPivot(controls, scene, raycaster, pointer, camera);
        }
      }}
      minPolarAngle={0}
      // Exactly level with the pivot, which sits on the floor, so the camera
      // can descend all the way to ground level without dipping below it.
      maxPolarAngle={Math.PI / 2}
      polarRotateSpeed={invertCameraY ? -1 : 1}
      smoothTime={cameraSmoothing ? 0.8 : 0.05}
      draggingSmoothTime={cameraSmoothing ? 0.4 : 0}
    />
  );
}
