// src/components/Shared/RichText.jsx
// Safe React entity renderer for @mentions, #hashtags, and http(s) links.
// Never uses dangerouslySetInnerHTML.

import React, { useMemo } from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { tokenizeRichText } from '../../utils/entityParser.js';

function RichTextContent({
  text = '',
  className = '',
  style,
  mentionClassName = 'font-semibold text-[var(--arv-info)] hover:underline focus:underline',
  hashtagClassName = 'font-semibold text-[var(--arv-brand-violet)] hover:underline focus:underline',
  linkClassName = 'underline text-[var(--arv-info)] hover:opacity-85 break-all',
  stopPropagation = true,
  onMentionClick,
  onHashtagClick,
  navigateFn = null,
  as: Component = 'span',
}) {
  const tokens = useMemo(() => tokenizeRichText(typeof text === 'string' ? text : ''), [text]);

  if (!tokens.length) return null;

  return (
    <Component className={className} style={style}>
      {tokens.map((token, idx) => {
        if (token.type === 'mention') {
          return (
            <button
              key={`m_${idx}_${token.value}`}
              type="button"
              className={`inline p-0 m-0 bg-transparent border-0 text-left cursor-pointer ${mentionClassName}`}
              onClick={(e) => {
                if (stopPropagation) e.stopPropagation();
                if (typeof onMentionClick === 'function') {
                  onMentionClick(token.value, e);
                  return;
                }
                if (typeof navigateFn === 'function') {
                  navigateFn(`/profile/${encodeURIComponent(token.value)}`);
                }
              }}
            >
              {token.raw}
            </button>
          );
        }

        if (token.type === 'hashtag') {
          return (
            <button
              key={`h_${idx}_${token.value}`}
              type="button"
              className={`inline p-0 m-0 bg-transparent border-0 text-left cursor-pointer ${hashtagClassName}`}
              onClick={(e) => {
                if (stopPropagation) e.stopPropagation();
                if (typeof onHashtagClick === 'function') {
                  onHashtagClick(token.value, e);
                  return;
                }
                if (typeof navigateFn === 'function') {
                  navigateFn(`/search?q=${encodeURIComponent(`#${token.value}`)}`);
                }
              }}
            >
              {token.raw}
            </button>
          );
        }

        if (token.type === 'url') {
          return (
            <a
              key={`u_${idx}_${token.value}`}
              href={token.value}
              target="_blank"
              rel="noopener noreferrer"
              className={linkClassName}
              onClick={(e) => {
                if (stopPropagation) e.stopPropagation();
              }}
            >
              {token.display || token.value}
            </a>
          );
        }

        return <React.Fragment key={`t_${idx}`}>{token.raw}</React.Fragment>;
      })}
    </Component>
  );
}

function RichTextWithRouter(props) {
  const routerNavigate = useNavigate();
  return <RichTextContent {...props} navigateFn={props.onNavigate || routerNavigate} />;
}

export function RichText(props) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RichTextWithRouter {...props} />;
  }
  return <RichTextContent {...props} navigateFn={props.onNavigate || null} />;
}

export default RichText;
