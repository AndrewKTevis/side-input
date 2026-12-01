# Custom pages

Use a self-contained HTML file for interactions beyond the built-in tasks. Send it as `config.html` or load it from a local `htmlPath`. Side Input injects `window.SideInput` in the iframe.

## Example

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Set the review level</title>
<label>Review level <input id="level" type="range" min="0" max="10" value="5"></label>
<p id="status" role="status"></p>
<script>
  const level = document.querySelector('#level');
  const status = document.querySelector('#status');
  const snapshot = () => ({ level: level.valueAsNumber });

  SideInput.ready.then(() => {
    level.value = SideInput.draft?.level ?? SideInput.state.level ?? 5;
    SideInput.onSubmit(snapshot);
  });
  level.addEventListener('change', async () => {
    try {
      await SideInput.saveDraft(snapshot());
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
    }
  });
</script>
</html>
```

The host's **Send** button calls `onSubmit` for the latest value. Use `return null` or throw a short error when the user needs to make a choice first. If a custom button calls `submit()` itself, set `ui.send: false` to avoid a second send button. Await saves and sends before showing success.

## Bridge

| API | Use |
| --- | --- |
| `await SideInput.ready` | Wait for the host to connect |
| `SideInput.state` | Current agent data |
| `SideInput.draft` | Saved draft, or null |
| `SideInput.session` | Task ID, revision, title, and status |
| `SideInput.saveDraft(data)` | Save a recoverable snapshot |
| `SideInput.submit(data)` | Send the result |
| `SideInput.emit(type, data)` | Send an event to the host |
| `SideInput.onSubmit(handler)` | Supply the current result to **Send** |
| `SideInput.onState(handler)` | Receive live data and draft updates |
| `SideInput.onAction(handler)` | Receive a host toolbar action by ID |

Subscriptions return an unsubscribe function. Use JSON values. Each bridge message is limited to 1 MiB. Events are limited to 64 KiB, and live state to 256 KiB. Use `updateState()` to change data without remounting the page.

## Input and assets

Use Pointer Events for pen, touch, and mouse. Capture the pointer during a drag and handle cancellation. Keep drawing local and save snapshots at useful points. Use a fixed logical coordinate space if the page can resize.

Side Input handles pinch and drag within the custom viewport. Add `data-side-input-gestures="off"` to regions that manage their own gestures. Optional footer zoom changes layout scale. Keep page-level buttons next to the content they affect. [Toolbar settings](API.md#toolbars-and-notes)

The iframe runs with `sandbox="allow-scripts"` and cannot read host credentials or make network requests. Inline its JavaScript and CSS. Embed local images as data URLs. Pass host data through state and use named events for actions. The local program decides how to handle those actions.

See [Pelican Ride](../examples/pelican-ride/index.html) for a view switch and [the shot board](../examples/experience/workbench.html) for draft editing and a separate live preview. [Examples](../examples/README.md)
