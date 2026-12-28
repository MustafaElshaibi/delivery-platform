import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

/// The home before it is known what can be ordered here: tiles, then a list.
class HomeSkeleton extends StatelessWidget {
  const HomeSkeleton({super.key});

  @override
  Widget build(BuildContext context) => const Column(
    children: [
      Skeleton(
        child: Padding(
          padding: EdgeInsets.fromLTRB(16, 16, 16, 8),
          child: Row(
            children: [
              Expanded(child: SkeletonBox(height: 112, radius: 20)),
              SizedBox(width: 12),
              Expanded(child: SkeletonBox(height: 112, radius: 20)),
              SizedBox(width: 12),
              Expanded(child: SkeletonBox(height: 112, radius: 20)),
            ],
          ),
        ),
      ),
      ListSkeleton(rows: 3),
    ],
  );
}
