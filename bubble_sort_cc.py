"""冒泡排序：原地、稳定的整数列表排序。"""


def bubble_sort(items):
    """按升序原地排序整数列表，并返回同一个列表对象。

    每一轮把未排序区间的最大值冒泡到区间末尾；若某一轮没有发生任何
    交换，说明列表已经有序，立即提前结束——已排序输入因此只需 O(n)。
    平均和最坏时间复杂度 O(n^2)，额外空间 O(1)。交换条件使用 >，
    相等元素不交换，排序保持稳定。
    """
    for end in range(len(items) - 1, 0, -1):
        swapped = False
        for i in range(end):
            if items[i] > items[i + 1]:
                items[i], items[i + 1] = items[i + 1], items[i]
                swapped = True
        if not swapped:
            break
    return items
