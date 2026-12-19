/**
 * Word Picker Screen
 * 分词选择页面：从底部弹出的面板，将文本按词/字拆分，用户可选择多个词，然后复制选中内容。
 */

import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { BottomSheetOverlay, BottomSheetScrollView } from '@/components/BottomSheetOverlay';
import { MessageToast } from '@/components/MessageToast';
import { localClipboard } from '@/services/clipboard/LocalClipboard';
import { Segment, useDefault } from 'segmentit';
import { useTheme } from '@/hooks/useTheme';
import { useTranslation } from 'react-i18next';

let segmentInstance: Segment | null = null;

function getSegment(): Segment {
  if (!segmentInstance) {
    segmentInstance = useDefault(new Segment());
  }
  return segmentInstance;
}

interface WordPickerScreenProps {
  text: string;
  onComplete: () => void;
}

/**
 * 将文本拆分为 token 数组。
 * - 使用 segmentit 对中文进行基于词组的分词
 * - 同时支持英文单词、标点、URL 等的识别
 * - 空白字符单独保留（用于渲染间距，不可选）
 */
function tokenize(text: string): string[] {
  const seg = getSegment();
  const result = seg.doSegment(text);
  return result.map((token) => token.w);
}

/**
 * 将文本按单个字符拆分。
 * - 拉丁字母/数字按连续序列（单词）拆分
 * - 其余字符（含CJK）逐字拆分
 */
function tokenizeByChar(text: string): string[] {
  return [...text].filter((char) => char.trim() !== '');
}

/**
 * 计算每个 token 在原始文本中的字符位置范围 [start, end)
 */
function tokenPositions(tokens: string[]): Array<[number, number]> {
  const positions: Array<[number, number]> = [];
  let offset = 0;
  for (const t of tokens) {
    positions.push([offset, offset + t.length]);
    offset += t.length;
  }
  return positions;
}

export const WordPickerScreen: React.FC<WordPickerScreenProps> = ({ text, onComplete }) => {
  const {
    theme: { colors },
  } = useTheme();
  const { t } = useTranslation();
  const errorId = useRef(0);
  const [copyError, setCopyError] = useState<{ id: number; text: string; type: 'error' } | null>(
    null
  );
  const clearCopyError = useCallback(() => {
    // 上次横幅的退场回调不能清除重试产生的新错误。
    setCopyError((current) => (current === copyError ? null : current));
  }, [copyError]);
  const [copying, setCopying] = useState(false);
  const [visible, setVisible] = useState(true);
  const [splitAll, setSplitAll] = useState(false);
  const tokens = useMemo(
    () => (splitAll ? tokenizeByChar(text) : tokenize(text)),
    [text, splitAll]
  );
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const prevTokensRef = useRef<string[]>(tokens);
  const prevSelectedRef = useRef<Set<number>>(selected);

  // 保持 ref 与最新 selected 同步
  useEffect(() => {
    prevSelectedRef.current = selected;
  }, [selected]);

  // 切换分词模式时，将旧选中映射到新 tokens
  useEffect(() => {
    const prevTokens = prevTokensRef.current;
    const prevSelected = prevSelectedRef.current;
    prevTokensRef.current = tokens;

    if (prevSelected.size === 0) return;

    // 计算旧选中 tokens 覆盖的字符位置集合
    const oldPositions = tokenPositions(prevTokens);
    const selectedChars = new Set<number>();
    for (const idx of prevSelected) {
      if (idx < oldPositions.length) {
        const [start, end] = oldPositions[idx];
        for (let c = start; c < end; c++) {
          selectedChars.add(c);
        }
      }
    }

    // 在新 tokens 中找出包含这些字符位置的索引
    const newPositions = tokenPositions(tokens);
    const newSelected = new Set<number>();
    newPositions.forEach(([start, end], i) => {
      // 只要 token 中有一个字符被选中，则该 token 选中
      for (let c = start; c < end; c++) {
        if (selectedChars.has(c)) {
          newSelected.add(i);
          break;
        }
      }
    });

    setSelected(newSelected);
  }, [tokens]);

  const toggleToken = useCallback((index: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelected(new Set(tokens.keys()));
  }, [tokens]);

  const clearSelection = useCallback(() => {
    setSelected(new Set());
  }, []);

  const hasSelection = selected.size > 0;
  const selectedText = hasSelection ? tokens.filter((_, i) => selected.has(i)).join('') : '';

  const handleCopy = async () => {
    if (!selectedText || copying) {
      return;
    }
    setCopying(true);
    setCopyError(null);
    try {
      await localClipboard.copyText(selectedText);
      setVisible(false);
    } catch (error) {
      setCopying(false);
      const reason = error instanceof Error ? error.message : '';
      setCopyError({
        id: ++errorId.current,
        text: reason || t('clipboard.copyFailed'),
        type: 'error',
      });
    }
  };

  // 自定义主色可能接近未选中的底色。两种状态文字同色时，用文字色描边区分。
  const selectedBorder = colors.onPrimary === colors.text ? colors.text + '80' : colors.primary;

  return (
    <BottomSheetOverlay
      expanded
      visible={visible}
      onRequestClose={() => setVisible(false)}
      title={t('wordPicker.title')}
      onDismiss={onComplete}
      onReplaced={onComplete}
    >
      {/* 选中预览 */}
      <BottomSheetScrollView
        style={[styles.previewContainer, { backgroundColor: colors.background }]}
        nestedScrollEnabled
      >
        <Text style={[styles.previewLabel, { color: colors.textSecondary }]}>
          {t('wordPicker.selectedCount', { count: selected.size })}
        </Text>
        <Text style={[styles.previewText, { color: colors.text }]}>
          {hasSelection ? selectedText : t('wordPicker.selectionHint')}
        </Text>
      </BottomSheetScrollView>

      {/* 分词区域 */}
      <BottomSheetScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.tokensContainer}
      >
        <View style={styles.tokensWrap}>
          {tokens.map((token, index) => {
            const isSelected = selected.has(index);
            return (
              <TouchableOpacity
                key={index}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                disabled={copying}
                onPress={() => toggleToken(index)}
                style={[
                  styles.token,
                  {
                    backgroundColor: isSelected ? colors.primary : colors.background,
                    borderColor: isSelected ? selectedBorder : colors.transparent,
                  },
                ]}
              >
                <Text
                  style={[styles.tokenText, { color: isSelected ? colors.onPrimary : colors.text }]}
                >
                  {token}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </BottomSheetScrollView>

      {copyError && (
        <MessageToast key={copyError.id} message={copyError} onMessageShown={clearCopyError} />
      )}

      {/* 底部操作栏 */}
      <View style={[styles.bottomBar, { borderTopColor: colors.divider }]}>
        <View
          accessibilityRole="radiogroup"
          style={[styles.modes, { backgroundColor: colors.background }]}
        >
          {[false, true].map((byChar) => {
            const active = splitAll === byChar;
            const label = byChar ? t('wordPicker.byChar') : t('wordPicker.byWord');
            return (
              <TouchableOpacity
                key={String(byChar)}
                accessibilityRole="radio"
                accessibilityState={{ checked: active }}
                hitSlop={{ top: 6, bottom: 6 }}
                style={[
                  styles.mode,
                  active && {
                    backgroundColor: colors.surface,
                    boxShadow: [
                      { offsetX: 0, offsetY: 1, blurRadius: 4, color: colors.borderSubtle },
                    ],
                  },
                ]}
                disabled={copying}
                onPress={() => setSplitAll(byChar)}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={[
                    styles.modeText,
                    { color: active ? colors.text : colors.recordSecondary },
                    active && styles.emphasis,
                  ]}
                >
                  {label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.action}
          disabled={copying}
          onPress={selectAll}
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[styles.label, { color: colors.text }]}
          >
            {t('common.selectAll')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.action}
          onPress={clearSelection}
          disabled={!hasSelection || copying}
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[styles.label, { color: hasSelection ? colors.text : colors.textTertiary }]}
          >
            {t('wordPicker.clearSelection')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.copyAction}
          onPress={handleCopy}
          disabled={!hasSelection || copying}
        >
          <View
            style={[
              styles.copyButton,
              { backgroundColor: hasSelection ? colors.primary : colors.disabled },
            ]}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[
                styles.label,
                styles.emphasis,
                { color: hasSelection ? colors.onPrimary : colors.textTertiary },
              ]}
            >
              {t('common.copy')}
            </Text>
          </View>
        </TouchableOpacity>
      </View>
    </BottomSheetOverlay>
  );
};

const styles = StyleSheet.create({
  previewContainer: {
    flexGrow: 0,
    height: 90,
    padding: 12,
    marginHorizontal: 16,
    marginTop: 4,
    borderRadius: 14,
  },
  previewLabel: {
    fontSize: 13,
    marginBottom: 4,
  },
  previewText: {
    fontSize: 15,
    lineHeight: 22,
  },
  scrollView: {
    flex: 1,
  },
  tokensContainer: {
    padding: 13,
  },
  tokensWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  token: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderWidth: 1,
    borderRadius: 10,
    margin: 3,
  },
  tokenText: {
    fontSize: 16,
    lineHeight: 22,
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  modes: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 11,
    width: 114,
    minWidth: 94,
    flexShrink: 1,
  },
  mode: {
    minWidth: 44,
    flex: 1,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 7,
    paddingHorizontal: 4,
  },
  modeText: { fontSize: 14 },
  emphasis: { fontWeight: '600' },
  action: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 44,
    maxWidth: 96,
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
  label: { fontSize: 15, fontWeight: '500' },
  copyAction: { minHeight: 44, justifyContent: 'center', width: 72 },
  copyButton: {
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    paddingHorizontal: 6,
  },
});
