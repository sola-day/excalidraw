import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";

import { SaveRoomButton } from "../collab/SaveRoomButton";

it("waits for confirmation, prevents duplicate saves and allows retry", async () => {
  let finish!: (saved: boolean) => void;
  const save = vi
    .fn()
    .mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    )
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(true);
  render(<SaveRoomButton save={save} />);
  const button = screen.getByRole("button", { name: "保存到云端" });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(save).toHaveBeenCalledTimes(1);
  finish(false);
  fireEvent.click(await screen.findByText("未保存完整，重试"));
  fireEvent.click(await screen.findByText("未保存完整，重试"));
  await screen.findByText("已保存到云端");
});
