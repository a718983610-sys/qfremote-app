import 'package:flutter/material.dart';

import '../../../app/design_tokens.dart';
import '../../../data/repositories/device_repository.dart';
import '../../core/widgets.dart';
import '../../reduced_motion.dart';
import 'device_list_view_model.dart';

/// 设备列表页（A-05 五层 MVVM 的 View 层：StatelessWidget，只渲染不可变
/// State、经事件入口回传事件，严格单向数据流）。
/// 数据源是 Drift 流（经 ViewModel），网络只写库，绝不直喂 UI。
/// [onOpenDevice]：点设备行打开远程会话（第 2 轮 #2：main.dart 传入，
/// 在设备槽 WebView 里加载 `#session/<nodeId>`）；不传时行不可点。
class DeviceListScreen extends StatelessWidget {
  const DeviceListScreen({
    super.key,
    required this.viewModel,
    this.onOpenDevice,
  });

  final DeviceListViewModel viewModel;
  final void Function(DeviceInfo device)? onOpenDevice;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: viewModel,
      builder: (context, _) {
        if (viewModel.loading) {
          return const Center(child: QfLoadingIndicator());
        }
        if (viewModel.error != null) {
          return QfErrorView(
            message: viewModel.error!,
            onRetry: () => viewModel.refresh(),
            retrying: viewModel.refreshing,
          );
        }
        final devices = viewModel.devices;
        final seen = <String>{};
        final repeated = {
          for (final d in devices) if (!seen.add(d.name)) d.name,
        };
        // 短屏大字（320×120、200%）时，空态整块落在视口外会被 onstage
        // 剪枝，里面的“立即同步”既找不到也点不到。因此空列表且未更新时，
        // 重试入口上移到横幅这一屏可见的位置，空态不再重复给同一个按钮
        // （否则 find.text 会同时命中两个，tap 判定不唯一）。
        final shortViewportRetry =
            viewModel.incomplete && !viewModel.refreshing && devices.isEmpty;
        return RefreshIndicator(
          onRefresh: () => viewModel.refresh(),
          child: CustomScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            slivers: [
              if (viewModel.incomplete)
                SliverToBoxAdapter(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const QfOfflineBanner(
                        message: '部分设备信息未更新，显示的可能不是最新状态，请下拉刷新重试',
                      ),
                      if (shortViewportRetry)
                        Padding(
                          padding: const EdgeInsets.only(
                              top: QfSpacing.xs, bottom: QfSpacing.xs),
                          child: QfOutlinedButton(
                            label: '立即同步',
                            onPressed: () => viewModel.refresh(),
                          ),
                        ),
                    ],
                  ),
                )
              else if (!viewModel.refreshing &&
                  devices.any((d) => !viewModel.hasCurrentStatus(d)))
                const SliverToBoxAdapter(
                  child: QfOfflineBanner(message: '部分设备状态待核实，请下拉刷新。'),
                ),
              if (viewModel.pendingCount > 0)
                SliverToBoxAdapter(
                  child: QfOfflineBanner(message: '有 ${viewModel.pendingCount} 条改动待同步'),
                ),
              if (viewModel.refreshing)
                const SliverToBoxAdapter(
                  child: QfLoadingBar(minHeight: 2),
                ),
              if (devices.isEmpty)
                SliverToBoxAdapter(
                  child: QfEmptyState(
                    title: viewModel.refreshing
                        ? '正在同步设备'
                        : viewModel.incomplete ? '设备列表尚未确认' : '暂无设备',
                    hint: viewModel.refreshing
                        ? '同步完成后会更新设备列表。'
                        : viewModel.incomplete
                            ? '本次未能获取完整结果，可重新同步。'
                            : '登录后，你的设备会出现在这里。',
                    action: shortViewportRetry
                        ? null
                        : QfOutlinedButton(
                            label: viewModel.refreshing ? '正在同步…' : '立即同步',
                            onPressed: viewModel.refreshing
                                ? null
                                : () => viewModel.refresh(),
                          ),
                  ),
                )
              else
                SliverList.builder(
                  itemCount: devices.length,
                  itemBuilder: (context, i) => _DeviceRow(
                    device: devices[i],
                    disambiguate: repeated.contains(devices[i].name),
                    viewModel: viewModel,
                    onOpenDevice: onOpenDevice,
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _DeviceRow extends StatelessWidget {
  const _DeviceRow({
    required this.device,
    required this.disambiguate,
    required this.viewModel,
    this.onOpenDevice,
  });

  final DeviceInfo device;
  final bool disambiguate;
  final DeviceListViewModel viewModel;
  final void Function(DeviceInfo device)? onOpenDevice;

  @override
  Widget build(BuildContext context) {
    final current = viewModel.hasCurrentStatus(device);
    final canTap = current && device.online && onOpenDevice != null;
    final status = QfStatusPill(
      status: !current
          ? QfStatus.warning
          : device.online ? QfStatus.online : QfStatus.offline,
      label: !current ? '待核实' : device.online ? '在线' : '离线',
    );
    final details = [
      if (device.groupName.isNotEmpty) device.groupName,
      if (device.os.isNotEmpty) device.os,
    ].join(' · ');
    final body = MediaQuery.textScalerOf(context).scale(QfTextSize.body);
    return LayoutBuilder(builder: (context, bounds) {
      // 至少为名称保留一行正文空间；窄窗/大字将状态移到整行信息下。
      final stack = bounds.maxWidth < body * 20 + QfSpacing.xxl;
      return ListTile(
        title: Text(device.name),
        subtitle: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (details.isNotEmpty) Text(details),
            if (disambiguate || details.isEmpty) Text('标识：${device.nodeId}'),
            if (stack) ...[
              const SizedBox(height: QfSpacing.xs),
              Align(alignment: AlignmentDirectional.centerStart, child: status),
            ],
          ],
        ),
        trailing: stack ? null : status,
        onTap: canTap ? () {
          if (viewModel.canOpen(device)) onOpenDevice!(device);
        } : null,
      );
    });
  }
}
