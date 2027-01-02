import { useRef } from "react";

/** A button that opens an explanation. `label` describes the button for screen readers, `title` names the pop-up. */
export function Popup({ button, className, label, title, children }) {
  const box = useRef(null);
  return (
    <>
      <button type="button" className={className} aria-label={label} onClick={() => box.current.showModal()}>{button}</button>
      <dialog className="coach-dialog" ref={box} aria-label={title} onClick={e => { if (e.target === box.current) box.current.close(); }}>
        <div>
          {children}
          <button type="button" className="btn btn-ghost coach-wide" onClick={e => { e.stopPropagation(); box.current.close(); }}>Close</button>
        </div>
      </dialog>
    </>
  );
}
