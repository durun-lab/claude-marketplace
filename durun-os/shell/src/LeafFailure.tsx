// 落ちた葉の表示。XP のアプリのエラーの知らせに倣い、何が止まったか、理由、次の一手（再読み込み）を並べる。
import { render } from 'preact';
import { Button, GroupBox } from '@durun-os/sdk';
import type { FailureView } from '@durun-os/system';

/** 部品とスキンで描く。消す関数は preact の木を外し、次の mount に古い木を残さない。 */
export const leafFailureView: FailureView = (el, info) => {
  const host = Object.assign(document.createElement('div'), { className: 'leaf-error' });
  el.append(host);
  render(
    <>
      <div class="leaf-error-head">
        <span class="leaf-error-icon" aria-hidden="true">
          ⚠️
        </span>
        <p class="leaf-error-title">{info.title} が止まりました。</p>
      </div>
      <GroupBox label="理由">
        <p class="leaf-error-detail">{info.message}</p>
      </GroupBox>
      <div class="leaf-error-actions">
        <Button primary onClick={info.reload}>
          再読み込み
        </Button>
      </div>
    </>,
    host,
  );
  return () => {
    render(null, host);
    host.remove();
  };
};
