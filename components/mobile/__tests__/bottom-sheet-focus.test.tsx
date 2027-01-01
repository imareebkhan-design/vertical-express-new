import test, { afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { useState } from "react";

let RTL: typeof import("@testing-library/react");
let Sheet: typeof import("../bottom-sheet-layout").BottomSheetLayout;
before(async () => {
  RTL = await import("@testing-library/react");
  ({ BottomSheetLayout: Sheet } = await import("../bottom-sheet-layout"));
});
afterEach(() => RTL.cleanup());

function Page() {
  const [open, setOpen] = useState(false);
  return (<><button onClick={() => setOpen(true)}>Open</button><Sheet isOpen={open} onClose={() => setOpen(false)} title="Filters"><button>First</button><button>Last</button></Sheet></>);
}

test("a sheet takes focus, Escape closes it, and focus goes back to what opened it", async () => {
  RTL.render(<Page />);
  const opener = RTL.screen.getByRole("button", { name: "Open" });
  opener.focus();
  RTL.fireEvent.click(opener);
  const dialog = RTL.screen.getByRole("dialog", { name: "Filters" });
  assert.ok(document.activeElement === dialog);
  /* Escape works from anywhere, not only when focus is already inside. */
  RTL.fireEvent.keyDown(document.body, { key: "Escape" });
  assert.equal(RTL.screen.queryByRole("dialog"), null);
  assert.ok(document.activeElement === opener);
});
